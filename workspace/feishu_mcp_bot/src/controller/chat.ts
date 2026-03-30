/**
 * 聊天控制器
 * Chat Controller
 *
 * 功能说明:
 * - 处理来自不同聊天提供者的消息
 * - 管理用户认证流程
 * - 协调代理服务和上下文服务
 * - 处理特殊命令（如清除上下文）
 *
 * Features:
 * - Handle messages from different chat providers
 * - Manage user authentication flow
 * - Coordinate agent service and context service
 * - Handle special commands (like clearing context)
 */

import { AgentService } from '../service/agent';
import { config } from '../config';
import { ContextService } from '../service/context';
import { ChatProvider, IncomingChatMessage } from '../provider/type';
import { Express } from 'express';
import { formatLocalExecResult, LocalExecService } from '../service/local-exec';
import { CodexBridgeImageInput, CodexBridgeService } from '../service/codex-bridge';
import { estimateTokensFromMessages, formatContextUsageFooter } from '../util/context-usage';
import { parseCodexExecDirective } from '../util/exec-directive';
import { LarkRecipientStore } from '../service/lark-recipient-store';
import { LarkPairingStore } from '../service/lark-pairing-store';
import { larkService } from '../service/lark';
import path from 'path';

const MAX_CODEX_AUTO_EXEC_STEPS = 3;
const MAX_BRIDGE_IMAGE_COUNT = 4;
const MAX_BRIDGE_IMAGE_BYTES = 5 * 1024 * 1024;

function formatCodexAutoExecReply(
  execResult: Awaited<ReturnType<LocalExecService['execute']>>,
  note: string,
  skillInfo: string,
  footer: string
): string {
  if (execResult.ok && execResult.stdout.trim()) {
    const lines = [execResult.stdout.trim()];
    if (execResult.stderr.trim()) {
      lines.push('\n[stderr]');
      lines.push(execResult.stderr.trim());
    }
    if (note) {
      lines.push('\n[bridge_note]');
      lines.push(note);
    }
    lines.push(skillInfo);
    lines.push(`\n${footer}`);
    return lines.join('\n');
  }

  return `${formatLocalExecResult(execResult)}${note ? `\n\nbridge_note:\n${note}` : ''}${skillInfo}\n\n${footer}`;
}

function formatCodexProgressMessage(cwd: string, progressItems: string[]): string {
  return [
    'Codex bridge 正在处理...',
    `工作目录：${cwd}`,
    '',
    '关键进度：',
    ...progressItems.map(item => `- ${item}`),
    '',
    '说明：这里只显示关键步骤，不展示原始推理内容。',
  ].join('\n');
}

function sanitizeCodexVisibleText(text: string): string {
  const hiddenLinePatterns = [
    /^(已运行|已查看|已读取|已搜索|已执行|已写入|已编辑)\s+/,
    /^(Ran|Read|Viewed|Searched|Executed|Wrote|Edited)\s+/i,
    /^正在思考\s*$/i,
  ];

  const keptLines = text
    .replace(/\r/g, '')
    .split('\n')
    .filter(line => {
      const trimmed = line.trim();
      if (!trimmed) {
        return true;
      }
      return !hiddenLinePatterns.some(pattern => pattern.test(trimmed));
    });

  return keptLines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function formatExecResultForModel(execResult: Awaited<ReturnType<LocalExecService['execute']>>): string {
  const lines = [
    `mode=${execResult.mode}`,
    `exit_code=${execResult.exitCode}`,
    `timed_out=${execResult.timedOut}`,
    `duration_ms=${execResult.durationMs}`,
  ];
  if (execResult.stdout.trim()) {
    lines.push('\n[stdout]');
    lines.push(execResult.stdout.trim());
  }
  if (execResult.stderr.trim()) {
    lines.push('\n[stderr]');
    lines.push(execResult.stderr.trim());
  }
  if (!execResult.stdout.trim() && !execResult.stderr.trim()) {
    lines.push('\n[output]');
    lines.push('(no output)');
  }
  return lines.join('\n');
}

function buildCodexExecFollowUpPrompt(
  originalPrompt: string,
  execDirective: { mode: 'cmd' | 'powershell'; command: string; note: string },
  execResult: Awaited<ReturnType<LocalExecService['execute']>>,
  forceFinal: boolean
): string {
  return [
    '继续完成同一个原始任务，不要只复述执行结果。',
    `原始任务：${originalPrompt}`,
    '',
    '刚才为了推进任务执行了本机命令：',
    `EXECUTE_${execDirective.mode.toUpperCase()}: ${execDirective.command}`,
    execDirective.note ? `执行前说明：${execDirective.note}` : '',
    '',
    '命令执行结果如下：',
    formatExecResultForModel(execResult),
    '',
    forceFinal
      ? '这是本轮允许的最后一次自动执行，请直接基于现有证据给出最完整结论、未验证项和下一步建议，不要再返回 EXECUTE_*。'
      : '请基于这些结果继续完成原始任务；只有在确实还需要更多本机信息时，再返回 EXECUTE_*。',
  ]
    .filter(Boolean)
    .join('\n');
}

function buildCodexFinalMessage(
  cwd: string,
  visibleText: string,
  skillInfo: string,
  footer: string,
  statusText: string = 'Codex bridge 已完成'
): string {
  return `${statusText}\n工作目录：${cwd}\n\n${visibleText}${skillInfo}\n\n${footer}`;
}

function buildImplicitCodexPrompt(message: IncomingChatMessage): string {
  const text = message.text.trim();
  if (text) {
    return text;
  }
  if (message.imageKeys.length === 1) {
    return '请分析这张图片，先描述画面内容，再给出关键信息。';
  }
  return `请综合分析这 ${message.imageKeys.length} 张图片，先概括内容，再给出关键信息。`;
}

/**
 * 聊天控制器类
 * Chat Controller Class
 * 负责协调多个聊天提供者的消息处理逻辑
 * Responsible for coordinating message processing logic across multiple chat providers
 */
export class ChatController {
  private readonly localExec = LocalExecService.fromEnv();
  private readonly codexBridge = CodexBridgeService.fromEnv();
  private readonly recipientStore = new LarkRecipientStore(
    process.env.LARK_CHAT_MAPPING_FILE || path.join(process.cwd(), 'output', 'lark-chat-mapping.json')
  );
  private readonly pairingStore = new LarkPairingStore(
    process.env.LARK_PAIRING_STATE_FILE || path.join(process.cwd(), 'output', 'lark-pairings.json')
  );

  private buildContextFooterFromMemory(userId: string, chatId?: string): string {
    const contextService = ContextService.getUserContextService(userId);
    const used = estimateTokensFromMessages(contextService.getContext().coreMessages as unknown[]);
    const max = Number(process.env.OPENAI_MAX_CONTEXT_TOKENS || 1000000);
    const sessionKey = chatId ? `${chatId}:${userId}` : undefined;
    return formatContextUsageFooter(used, max, {
      model: sessionKey ? this.codexBridge.getCurrentModel(sessionKey) : config.agent.modelName,
      reasoning: sessionKey ? this.codexBridge.getCurrentReasoningEffort(sessionKey) : config.agent.reasoningEffort,
    });
  }

  private isExecCommand(query: string): boolean {
    return query.startsWith('/exec ') || query.startsWith('/ps ') || query === '/exec-help';
  }

  private isCodexCommand(query: string): boolean {
    return (
      query === '/codex' ||
      query.startsWith('/codex ') ||
      query === '/codex-help' ||
      query === '/codex-reset' ||
      query === '/codex-skills'
    );
  }

  private isCodexModelCommand(query: string): boolean {
    return query === '/codex-model' || query.startsWith('/codex-model ');
  }

  private isCodexDirCommand(query: string): boolean {
    return query === '/codex-dir' || query.startsWith('/codex-dir ') || query === '/codex-dir-reset';
  }

  private isAuthCommand(query: string): boolean {
    return query === '/login' || query === '/logout' || query === '/auth-status';
  }

  private isPairingApproveCommand(query: string): boolean {
    return /^pairing\s+approve\s+feishu\s+/i.test(query.trim());
  }

  private async loadCodexBridgeImages(
    provider: ChatProvider,
    message: IncomingChatMessage,
    pushProgress: (summary: string) => Promise<void>
  ): Promise<CodexBridgeImageInput[]> {
    if (provider.providerId !== 'feishu' || message.imageKeys.length === 0) {
      return [];
    }

    const limitedKeys = message.imageKeys.slice(0, MAX_BRIDGE_IMAGE_COUNT);
    if (message.imageKeys.length > limitedKeys.length) {
      await pushProgress(`图片过多，本轮仅分析前 ${limitedKeys.length} 张`);
    }

    await pushProgress(`正在读取 ${limitedKeys.length} 张图片内容`);
    const results: CodexBridgeImageInput[] = [];
    for (const imageKey of limitedKeys) {
      try {
        const resource = await larkService.downloadMessageResource(message.messageId, imageKey, 'image');
        if (resource.buffer.length > MAX_BRIDGE_IMAGE_BYTES) {
          await pushProgress(`已跳过过大的图片: ${imageKey}`);
          continue;
        }
        const mimeType = resource.mimeType.split(';')[0].trim() || 'image/png';
        results.push({
          dataUrl: `data:${mimeType};base64,${resource.buffer.toString('base64')}`,
          mimeType,
          source: imageKey,
        });
      } catch {
        await pushProgress(`图片读取失败，已跳过: ${imageKey}`);
      }
    }

    if (results.length > 0) {
      await pushProgress(`已加载 ${results.length} 张图片`);
    }
    return results;
  }

  private async runCodexBridgeConversation(
    provider: ChatProvider,
    userId: string,
    chatId: string,
    prompt: string,
    message: IncomingChatMessage
  ): Promise<void> {
    const memoryFooter = this.buildContextFooterFromMemory(userId, chatId);
    if (!this.codexBridge.enabled) {
      await provider.sendMessage(
        chatId,
        `Codex bridge 未开启。请在 .env 设置 CODEX_BRIDGE_ENABLED=true 后重启服务。\n\n${memoryFooter}`
      );
      return;
    }

    if (!this.codexBridge.isOwnerAllowed(userId)) {
      await provider.sendMessage(chatId, `当前用户(${userId})无权使用 Codex bridge。\n\n${memoryFooter}`);
      return;
    }

    const sessionKey = `${chatId}:${userId}`;
    const cwd = this.codexBridge.getCurrentWorkdir(sessionKey);
    const progressItems: string[] = ['已接收请求'];
    const { messageId } = await provider.sendMessage(chatId, formatCodexProgressMessage(cwd, progressItems));
    const pushProgress = async (summary: string) => {
      const normalized = summary.trim();
      if (!normalized) {
        return;
      }
      if (progressItems[progressItems.length - 1] !== normalized) {
        progressItems.push(normalized);
      }
      const visibleItems = progressItems.slice(-6);
      await provider.updateMessage(messageId, formatCodexProgressMessage(cwd, visibleItems));
    };

    try {
      const bridgeImages = await this.loadCodexBridgeImages(provider, message, pushProgress);
      if (!prompt.trim() && bridgeImages.length === 0) {
        await provider.updateMessage(messageId, `请发送文本、富文本或图片消息。\n\n${memoryFooter}`);
        return;
      }

      let currentPrompt = prompt;
      let currentImages = bridgeImages;
      let autoExecSteps = 0;

      while (true) {
        const result = await this.codexBridge.ask(
          sessionKey,
          currentPrompt,
          cwd,
          async update => {
            await pushProgress(update.summary);
          },
          currentImages
        );
        currentImages = [];
        const footer = formatContextUsageFooter(result.contextUsedTokens, result.maxContextTokens, {
          model: result.model,
          reasoning: result.reasoningEffort,
        });
        const execDirective = parseCodexExecDirective(result.rawText);
        const forceFinal = autoExecSteps >= MAX_CODEX_AUTO_EXEC_STEPS;

        if (execDirective && this.codexBridge.autoExecEnabled && !forceFinal) {
          if (!this.localExec.enabled) {
            await provider.updateMessage(
              messageId,
              'Codex bridge 识别到需要本机执行，但 LOCAL_EXEC_ENABLED=false，请先开启本机执行能力。'
            );
            return;
          }

          await pushProgress(`模型建议执行本机命令，正在执行 (${execDirective.mode})`);
          console.log('[codex-bridge] auto-exec start', execDirective.mode, execDirective.command);
          const execResult = await this.localExec.execute(execDirective.mode, execDirective.command, cwd);
          console.log(
            '[codex-bridge] auto-exec done',
            `ok=${execResult.ok}`,
            `timeout=${execResult.timedOut}`,
            `exit=${execResult.exitCode}`
          );
          autoExecSteps += 1;
          const nextForceFinal = autoExecSteps >= MAX_CODEX_AUTO_EXEC_STEPS;
          await pushProgress(
            nextForceFinal
              ? '本机命令执行完成，正在基于现有结果生成最终结论'
              : '本机命令执行完成，正在继续分析原始任务'
          );
          currentPrompt = buildCodexExecFollowUpPrompt(prompt, execDirective, execResult, nextForceFinal);
          continue;
        }

        if (execDirective && forceFinal) {
          const visibleText = sanitizeCodexVisibleText(result.text) || '已达到自动执行步数上限，但未生成可展示的最终文本。';
          const skillInfo =
            result.usedSkills.length > 0 ? `\n\n[skills] ${result.usedSkills.join(', ')}` : '\n\n[skills] (none)';
          await provider.updateMessage(
            messageId,
            buildCodexFinalMessage(
              cwd,
              `已达到自动执行步数上限，下面给出当前最完整结果：\n\n${visibleText}`,
              skillInfo,
              footer,
              'Codex bridge 已完成'
            )
          );
          this.codexBridge.rememberTurn(sessionKey, prompt, visibleText);
          return;
        }

        const visibleText = sanitizeCodexVisibleText(result.text) || '任务已完成，但未生成可展示的文本结果。';
        const skillInfo =
          result.usedSkills.length > 0 ? `\n\n[skills] ${result.usedSkills.join(', ')}` : '\n\n[skills] (none)';
        await provider.updateMessage(messageId, buildCodexFinalMessage(cwd, visibleText, skillInfo, footer));
        this.codexBridge.rememberTurn(sessionKey, prompt, visibleText);
        return;
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      await provider.updateMessage(messageId, `Codex bridge 调用失败：${detail}\n\n${memoryFooter}`);
    }
  }

  private async handlePairingApproveCommand(
    provider: ChatProvider,
    userId: string,
    chatId: string,
    query: string
  ): Promise<boolean> {
    if (!this.isPairingApproveCommand(query)) {
      return false;
    }

    if (!this.codexBridge.isOwnerAllowed(userId)) {
      await provider.sendMessage(chatId, `当前用户(${userId})无权执行 pairing approve。`);
      return true;
    }

    const matched = query.trim().match(/^pairing\s+approve\s+feishu\s+([A-Z0-9]+)(?:\s+(.+))?$/i);
    if (!matched) {
      await provider.sendMessage(chatId, '命令格式错误。用法：pairing approve feishu <code> [remark]');
      return true;
    }

    const code = matched[1].trim().toUpperCase();
    const remark = matched[2]?.trim();
    const pairing = this.pairingStore.approve(code, remark);
    if (!pairing) {
      await provider.sendMessage(chatId, `Pairing code 无效或已过期：${code}`);
      return true;
    }

    const recipient = this.recipientStore.approve(pairing.openId, {
      chatId: pairing.chatId,
      remark: remark || pairing.remark,
    });
    const displayName = recipient.remark || recipient.name || recipient.openId;
    await provider.sendMessage(
      chatId,
      [
        'Pairing approved.',
        `provider: feishu`,
        `code: ${code}`,
        `target: ${displayName}`,
        `open_id: ${recipient.openId}`,
        `chat_id: ${recipient.chatId || '(missing)'}`,
      ].join('\n')
    );
    return true;
  }

  private async ensurePairedRecipient(provider: ChatProvider, userId: string, chatId: string): Promise<boolean> {
    if (provider.providerId !== 'feishu') {
      return true;
    }
    if (this.recipientStore.isApproved(userId)) {
      return true;
    }

    const pairing = this.pairingStore.createOrRefresh(userId, chatId);
    await provider.sendMessage(
      chatId,
      [
        'OpenClaw: access not configured.',
        `Your Feishu user id: ${userId}`,
        `Pairing code: ${pairing.code}`,
        'Ask the bot owner to approve with:',
        `pairing approve feishu ${pairing.code}`,
      ].join('\n')
    );
    return false;
  }

  private likelyNeedsUserAccessToken(query: string): boolean {
    const text = query.toLowerCase();
    const strongSignals = [
      '我的文档',
      '我的知识库',
      '我的日历',
      '我的通讯录',
      '我的联系人',
      '我的聊天',
      '我的群',
      '个人文档',
      '个人知识库',
      '个人日历',
      '个人通讯录',
      '私有文档',
      '私有知识库',
      '私有数据',
      '通讯录',
      '联系人',
      '成员列表',
      '日历',
      '知识库',
    ];
    return strongSignals.some(keyword => text.includes(keyword));
  }

  private async handleAuthCommand(
    provider: ChatProvider,
    userId: string,
    chatId: string,
    query: string
  ): Promise<void> {
    const contextService = ContextService.getUserContextService(userId);
    const footer = this.buildContextFooterFromMemory(userId, chatId);

    if (query === '/login') {
      await provider.sendMessage(
        chatId,
        `请点击以下链接完成用户授权登录：\n${provider.authorizeUrl}\n\n说明：登录后将升级为 user_access_token，用于访问用户资源。\n\n${footer}`
      );
      return;
    }

    if (query === '/logout') {
      await contextService.clearAuthToken();
      await provider.sendMessage(chatId, `已清除本地登录态，后续将默认使用应用身份。\n\n${footer}`);
      return;
    }

    await provider.sendMessage(chatId, `${contextService.getAuthStatusText()}\n\n${footer}`);
  }

  private async handleCodexDirCommand(
    provider: ChatProvider,
    userId: string,
    chatId: string,
    query: string
  ): Promise<void> {
    const sessionKey = `${chatId}:${userId}`;
    const footer = this.buildContextFooterFromMemory(userId, chatId);

    if (query === '/codex-dir') {
      await provider.sendMessage(
        chatId,
        `当前工作目录：\n${this.codexBridge.getCurrentWorkdir(sessionKey)}\n\n可用命令：\n- /codex-dir <绝对路径或目录名>\n- /codex-dir list\n- /codex-dir -list\n- /codex-dir-reset\n\n${footer}`
      );
      return;
    }

    if (query === '/codex-dir-reset') {
      const resetDir = this.codexBridge.resetWorkdir(sessionKey);
      await provider.sendMessage(chatId, `已恢复默认工作目录：\n${resetDir}\n\n${footer}`);
      return;
    }

    const input = query.replace(/^\/codex-dir\s+/, '').trim();
    if (input.toLowerCase() === 'list' || input.toLowerCase() === '-list') {
      const hints = this.codexBridge.listWorkdirHints();
      const text = hints.length > 0 ? hints.join('\n') : '(no directories found)';
      await provider.sendMessage(chatId, `可选工作目录：\n${text}\n\n${footer}`);
      return;
    }

    try {
      const targetDir = this.codexBridge.resolveAndSetWorkdir(sessionKey, input);
      await provider.sendMessage(chatId, `工作目录已切换为：\n${targetDir}\n\n${footer}`);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      await provider.sendMessage(chatId, `切换工作目录失败：${detail}\n\n${footer}`);
    }
  }

  private async handleExecCommand(
    provider: ChatProvider,
    userId: string,
    chatId: string,
    query: string
  ): Promise<void> {
    const sessionKey = `${chatId}:${userId}`;
    const cwd = this.codexBridge.getCurrentWorkdir(sessionKey);
    const footer = this.buildContextFooterFromMemory(userId, chatId);
    if (query === '/exec-help') {
      await provider.sendMessage(
        chatId,
        [
          '本机控制命令：',
          '- /exec <cmd>  使用 cmd.exe 执行',
          '- /ps <script> 使用 powershell 执行',
          '- /codex-dir <路径> 切换当前会话工作目录',
          '- /clear        清空会话上下文',
        ].join('\n') + `\n\n${footer}`
      );
      return;
    }

    if (!this.localExec.enabled) {
      await provider.sendMessage(
        chatId,
        `本机命令执行能力未开启。请在 .env 设置 LOCAL_EXEC_ENABLED=true 后重启服务。\n\n${footer}`
      );
      return;
    }

    const mode = query.startsWith('/ps ') ? 'powershell' : 'cmd';
    const command = query.replace(/^\/(exec|ps)\s+/, '').trim();

    await provider.sendMessage(chatId, `开始执行本机命令 (${mode})...\n工作目录：${cwd}`);
    try {
      const result = await this.localExec.execute(mode, command, cwd);
      await provider.sendMessage(chatId, `${formatLocalExecResult(result)}\n\n${footer}`);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      await provider.sendMessage(chatId, `本机命令执行异常：${detail}\n\n${footer}`);
    }
  }

  private async handleCodexCommand(
    provider: ChatProvider,
    userId: string,
    chatId: string,
    message: IncomingChatMessage
  ): Promise<void> {
    const query = message.text;
    const memoryFooter = this.buildContextFooterFromMemory(userId, chatId);
    if (!this.codexBridge.enabled) {
      await provider.sendMessage(
        chatId,
        `Codex bridge 未开启。请在 .env 设置 CODEX_BRIDGE_ENABLED=true 后重启服务。\n\n${memoryFooter}`
      );
      return;
    }

    if (!this.codexBridge.isOwnerAllowed(userId)) {
      await provider.sendMessage(chatId, `当前用户(${userId})无权使用 Codex bridge。\n\n${memoryFooter}`);
      return;
    }

    if (query === '/codex-help' || query === '/codex') {
      await provider.sendMessage(chatId, `${this.codexBridge.getHelpText()}\n\n${memoryFooter}`);
      return;
    }

    const sessionKey = `${chatId}:${userId}`;

    if (query === '/codex-reset') {
      this.codexBridge.resetSession(sessionKey);
      await provider.sendMessage(chatId, `Codex bridge 会话已重置。\n\n${memoryFooter}`);
      return;
    }

    if (query === '/codex-skills') {
      const names = this.codexBridge.listSkillNames();
      const text = names.length > 0 ? names.join(', ') : '(no skills found)';
      await provider.sendMessage(chatId, `可用 Skills(${names.length}):\n${text}\n\n${memoryFooter}`);
      return;
    }

    const prompt = query.replace(/^\/codex\s+/, '').trim();
    if (!prompt) {
      await provider.sendMessage(chatId, `${this.codexBridge.getHelpText()}\n\n${memoryFooter}`);
      return;
    }
    await this.runCodexBridgeConversation(provider, userId, chatId, prompt, message);
  }

  private async handleCodexModelCommand(
    provider: ChatProvider,
    userId: string,
    chatId: string,
    query: string
  ): Promise<void> {
    const sessionKey = `${chatId}:${userId}`;
    const footer = this.buildContextFooterFromMemory(userId, chatId);
    const input = query.replace(/^\/codex-model\s*/, '').trim();

    if (!input) {
      await provider.sendMessage(chatId, `${this.codexBridge.getModelStatusText(sessionKey)}\n\n${footer}`);
      return;
    }

    if (input === 'list' || input === '-list') {
      await provider.sendMessage(chatId, `${this.codexBridge.listModelHints()}\n\n${footer}`);
      return;
    }

    if (input === 'reset') {
      const current = this.codexBridge.resetModelConfig(sessionKey);
      await provider.sendMessage(
        chatId,
        `已恢复默认模型配置：\nmodel=${current.model}\nreasoning=${current.reasoningEffort}\n\n${this.buildContextFooterFromMemory(userId, chatId)}`
      );
      return;
    }

    if (input.startsWith('reasoning ')) {
      const effort = input.slice('reasoning '.length).trim();
      const currentEffort = this.codexBridge.setReasoningEffort(sessionKey, effort);
      await provider.sendMessage(
        chatId,
        `推理等级已切换为：${currentEffort}\n\n${this.buildContextFooterFromMemory(userId, chatId)}`
      );
      return;
    }

    const parts = input.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      const model = this.codexBridge.setModel(sessionKey, parts[0]);
      const effort = this.codexBridge.setReasoningEffort(sessionKey, parts[1]);
      await provider.sendMessage(
        chatId,
        `模型配置已切换：\nmodel=${model}\nreasoning=${effort}\n\n${this.buildContextFooterFromMemory(userId, chatId)}`
      );
      return;
    }

    const model = this.codexBridge.setModel(sessionKey, input);
    await provider.sendMessage(
      chatId,
      `模型已切换为：${model}\n\n${this.buildContextFooterFromMemory(userId, chatId)}`
    );
  }

  /**
   * 构造函数
   * Constructor
   * @param providers 聊天 Provider 数组 / Array of chat providers
   */
  constructor(private readonly providers: ChatProvider[]) {}

  /**
   * 注册所有聊天提供者的事件监听器和路由
   * Register event listeners and routes for all chat providers
   * @param app Express应用实例 / Express application instance
   */
  register(app: Express) {
    for (const provider of this.providers) {
      /**
       * 注册消息接收事件处理器
       * Register message receive event handler
       * 当收到用户消息时触发
       * Triggered when receiving user messages
       */
      provider.registerMessageReceiveEvent(app, async (userId, chatId, message) => {
        const agentService = AgentService.getUserAgentService(userId, provider);
        const contextService = ContextService.getUserContextService(userId);
        const query = message.text;
        const sessionKey = `${chatId}:${userId}`;

        if (query && (await this.handlePairingApproveCommand(provider, userId, chatId, query))) {
          return;
        }

        if (!(await this.ensurePairedRecipient(provider, userId, chatId))) {
          return;
        }

        /**
         * 处理清除上下文命令
         * Handle clear context command
         * 用户发送 /clear 命令时清除聊天历史
         * Clear chat history when user sends /clear command
         */
        if (query.startsWith('/clear')) {
          contextService.cleanMessage();
          this.codexBridge.resetSession(sessionKey);
          const footer = this.buildContextFooterFromMemory(userId, chatId);
          await provider.sendMessage(chatId, `已清除会话上下文与桥接会话。\n\n${footer}`);
          return;
        }

        // 处理本机命令执行命令
        // Handle local execution commands
        if (this.isExecCommand(query)) {
          await this.handleExecCommand(provider, userId, chatId, query);
          return;
        }

        if (this.isCodexModelCommand(query)) {
          await this.handleCodexModelCommand(provider, userId, chatId, query);
          return;
        }

        if (this.isCodexDirCommand(query)) {
          await this.handleCodexDirCommand(provider, userId, chatId, query);
          return;
        }

        if (this.isAuthCommand(query)) {
          await this.handleAuthCommand(provider, userId, chatId, query);
          return;
        }

        if (this.isCodexCommand(query)) {
          await this.handleCodexCommand(provider, userId, chatId, message);
          return;
        }

        if (provider.providerId === 'feishu' && this.codexBridge.enabled && (query.trim() || message.imageKeys.length > 0)) {
          const prompt = buildImplicitCodexPrompt(message);
          await this.runCodexBridgeConversation(provider, userId, chatId, prompt, message);
          return;
        }

        if (message.imageKeys.length > 0) {
          await provider.sendMessage(
            chatId,
            `当前未开启桥接图片分析。请启用 CODEX_BRIDGE_ENABLED 后重试。\n\n${this.buildContextFooterFromMemory(userId, chatId)}`
          );
          return;
        }

        if (!contextService.isLogin && this.likelyNeedsUserAccessToken(query)) {
          await provider.sendMessage(
            chatId,
            `这个请求看起来需要访问你的用户资源，请先发送 /login 完成授权。\n\n${this.buildContextFooterFromMemory(userId, chatId)}`
          );
          return;
        }

        /**
         * 生成AI响应
         * Generate AI response
         * 用户已登录，开始处理消息并生成智能回复
         * User is logged in, start processing message and generate intelligent response
         */
        await agentService.generateResponse(chatId, query);
      });

      /**
       * 注册授权回调处理器
       * Register authorization callback handler
       * 处理用户完成OAuth授权后的回调
       * Handle callback after user completes OAuth authorization
       */
      provider.registerAuthCallback(app, async authInfo => {
        // 获取用户上下文服务并添加认证令牌
        // Get user context service and add auth token
        const contextService = ContextService.getUserContextService(authInfo.userId);
        contextService.addAuthToken(authInfo);
      });
    }
  }
}
