/**
 * 飞书/Lark聊天提供者实现
 * Lark Chat Provider Implementation
 *
 * 功能说明:
 * - 实现飞书/Lark平台的消息收发
 * - 处理飞书/LarkOAuth授权流程
 * - 生成飞书/Lark卡片消息格式
 * - 监听飞书/LarkWebhook事件
 *
 * Features:
 * - Implement Lark platform message sending/receiving
 * - Handle Lark OAuth authorization flow
 * - Generate Lark card message format
 * - Listen to Lark webhook events
 */

import * as Lark from '@larksuiteoapi/node-sdk';
import { larkService } from '../service/lark';
import { LarkRecipientStore } from '../service/lark-recipient-store';
import { AuthInfo, ChatProvider, IncomingChatMessage, Message } from './type';
import { safeParseJSON } from '../util';
import { Express, Request, Response } from 'express';
import { config } from '../config';
import { parseMessages2Markdown } from '../util/message';
import path from 'path';

/**
 * 生成飞书/Lark卡片消息格式
 * Generate Lark card message format
 * @param content 消息内容 / Message content
 * @returns 飞书/Lark卡片JSON结构 / Lark card JSON structure
 */
export function generateLarkCardMessage(content: string) {
  const cardContent = splitCardContent(content);
  return {
    schema: '2.0',
    config: {
      update_multi: true,
      streaming_mode: false,
    },
    ...(cardContent.headerTitle
      ? {
          header: {
            template: cardContent.headerTemplate,
            title: {
              content: cardContent.headerTitle,
              tag: 'plain_text',
            },
          },
        }
      : {}),
    body: {
      direction: 'vertical',
      padding: '12px 12px 12px 12px',
      elements: [
        {
          tag: 'markdown',
          content: cardContent.bodyContent,
          text_align: 'left',
          text_size: 'normal',
          margin: '0px 0px 0px 0px',
        },
      ],
    },
  };
}

function truncatePlainText(text: string, maxChars: number): string {
  if (text.length <= maxChars) {
    return text;
  }
  return `${text.slice(0, Math.max(0, maxChars - 3)).trimEnd()}...`;
}

function compactContextFooter(line: string): string {
  const match = line.match(/^\[context used\s+(\S+)\s+max\s+(\S+)(?:\s+model\s+(\S+))?(?:\s+reasoning\s+(\S+))?\]$/i);
  if (!match) {
    return line.replace(/^\[|\]$/g, '');
  }
  const parts = [`ctx ${match[1]}/${match[2]}`];
  if (match[3]) {
    parts.push(match[3]);
  }
  if (match[4]) {
    parts.push(match[4]);
  }
  return parts.join(' | ');
}

function compactWorkdirLine(line: string): string {
  const value = line.replace(/^工作目录[：:]\s*/, '').trim();
  if (!value) {
    return 'dir';
  }
  const base = path.basename(value.replace(/[\\/]+$/, '')) || value;
  return `dir ${base}`;
}

function summarizeSkillsLine(line: string): string {
  const raw = line.replace(/^skills:\s*/i, '').trim();
  if (!raw) {
    return 'skills none';
  }
  const parts = raw.split(/\s*,\s*/).filter(Boolean);
  if (parts.length <= 2) {
    return `skills ${parts.join(', ')}`;
  }
  return `skills ${parts.slice(0, 2).join(', ')} +${parts.length - 2}`;
}

function getHeaderTemplate(statusLine: string): string {
  const normalized = statusLine.toLowerCase();
  if (normalized.includes('调用失败') || normalized.includes('failed') || normalized.includes('error')) {
    return 'red';
  }
  if (normalized.includes('已完成') || normalized.includes('completed') || normalized.includes('done')) {
    return 'green';
  }
  return 'turquoise';
}

function getStatusLabel(statusLine: string): string {
  const normalized = statusLine.toLowerCase();
  if (normalized.includes('调用失败') || normalized.includes('failed') || normalized.includes('error')) {
    return 'FAILED';
  }
  if (normalized.includes('已完成') || normalized.includes('completed') || normalized.includes('done')) {
    return 'DONE';
  }
  return 'RUNNING';
}

function splitCardContent(content: string): { headerTitle: string; headerTemplate: string; bodyContent: string } {
  const normalized = content.replace(/\r/g, '');
  const lines = normalized.split('\n');
  let statusLine = '';
  let workdirLine = '';
  let skillsLine = '';
  let contextLine = '';
  const bodyLines: string[] = [];
  let hasCodexSystemInfo = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      bodyLines.push(line);
      continue;
    }

    if (/^Codex bridge 正在处理/.test(trimmed)) {
      hasCodexSystemInfo = true;
      statusLine = trimmed.replace(/\.\.\.$/, '');
      continue;
    }

    if (/^Codex bridge /.test(trimmed)) {
      hasCodexSystemInfo = true;
      statusLine = trimmed;
      continue;
    }

    if (/^工作目录[：:]/.test(trimmed)) {
      hasCodexSystemInfo = true;
      workdirLine = compactWorkdirLine(trimmed);
      continue;
    }

    if (/^\[skills\]/i.test(trimmed)) {
      hasCodexSystemInfo = true;
      skillsLine = trimmed.replace(/^\[skills\]\s*/i, 'skills: ');
      continue;
    }

    if (/^\[context used /i.test(trimmed)) {
      hasCodexSystemInfo = true;
      contextLine = compactContextFooter(trimmed);
      continue;
    }

    bodyLines.push(line);
  }

  const bodyContent = bodyLines.join('\n').replace(/\n{3,}/g, '\n\n').trim() || normalized.trim();
  const headerLines: string[] = [];
  const headerTemplate = getHeaderTemplate(statusLine);
  const statusLabel = getStatusLabel(statusLine);
  const firstLine = `CODEX BRIDGE [${statusLabel}]`;
  const secondLine = [workdirLine, skillsLine ? summarizeSkillsLine(skillsLine) : '']
    .filter(Boolean)
    .join(' | ');

  headerLines.push(truncatePlainText(firstLine, 80));
  if (secondLine) {
    headerLines.push(truncatePlainText(secondLine, 110));
  }
  if (contextLine) {
    headerLines.push(truncatePlainText(contextLine, 110));
  }

  const headerTitle = hasCodexSystemInfo ? headerLines.join('\n') : '';

  return {
    headerTitle,
    headerTemplate,
    bodyContent,
  };
}

function uniqueStrings(values: string[]): string[] {
  return [...new Set(values.map(item => item.trim()).filter(Boolean))];
}

function pickPostLocaleBlock(content: any): any {
  if (!content || typeof content !== 'object') {
    return null;
  }
  if (content.zh_cn && typeof content.zh_cn === 'object') {
    return content.zh_cn;
  }
  const candidates = Object.values(content).filter(value => value && typeof value === 'object');
  return candidates[0] || null;
}

function parsePostMessage(content: any): { text: string; imageKeys: string[] } {
  const localeBlock = pickPostLocaleBlock(content);
  if (!localeBlock) {
    return { text: '', imageKeys: [] };
  }

  const textParts: string[] = [];
  if (typeof localeBlock.title === 'string' && localeBlock.title.trim()) {
    textParts.push(localeBlock.title.trim());
  }

  const imageKeys: string[] = [];
  const rows = Array.isArray(localeBlock.content) ? localeBlock.content : [];
  for (const row of rows) {
    if (!Array.isArray(row)) continue;
    for (const item of row) {
      if (!item || typeof item !== 'object') continue;
      switch (item.tag) {
        case 'text':
          if (typeof item.text === 'string' && item.text.trim()) {
            textParts.push(item.text.trim());
          }
          break;
        case 'a':
          if (typeof item.text === 'string' && item.text.trim()) {
            textParts.push(item.text.trim());
          } else if (typeof item.href === 'string' && item.href.trim()) {
            textParts.push(item.href.trim());
          }
          break;
        case 'at':
          if (typeof item.user_name === 'string' && item.user_name.trim()) {
            textParts.push(`@${item.user_name.trim()}`);
          }
          break;
        case 'img':
          if (typeof item.image_key === 'string' && item.image_key.trim()) {
            imageKeys.push(item.image_key.trim());
          } else if (typeof item.file_key === 'string' && item.file_key.trim()) {
            imageKeys.push(item.file_key.trim());
          }
          break;
        default:
          break;
      }
    }
  }

  return {
    text: textParts.join(' ').replace(/\s+/g, ' ').trim(),
    imageKeys: uniqueStrings(imageKeys),
  };
}

function parseIncomingChatMessage(messageEvent: any): IncomingChatMessage | null {
  const messageId = messageEvent.message?.message_id || '';
  const messageType = messageEvent.message?.message_type || '';
  const content: any = safeParseJSON(messageEvent.message?.content, {});

  if (messageType === 'text') {
    const text = typeof content.text === 'string' ? content.text.trim() : '';
    return { messageId, messageType, text, imageKeys: [] };
  }

  if (messageType === 'image') {
    const imageKey =
      typeof content.image_key === 'string'
        ? content.image_key.trim()
        : typeof content.file_key === 'string'
          ? content.file_key.trim()
          : '';
    return { messageId, messageType, text: '', imageKeys: uniqueStrings([imageKey]) };
  }

  if (messageType === 'post') {
    const parsed = parsePostMessage(content);
    return { messageId, messageType, text: parsed.text, imageKeys: parsed.imageKeys };
  }

  return null;
}

/**
 * 飞书/Lark聊天提供者类
 * Lark Chat Provider Class
 * 实现ChatProvider接口，提供飞书/Lark平台特有的功能
 * Implements ChatProvider interface with Lark platform-specific features
 */
export class LarkChatProvider implements ChatProvider {
  readonly providerId = 'feishu';
  private readonly eventDedupTtlMs = 5 * 60 * 1000;
  private readonly recentEventIds = new Map<string, number>();
  private readonly recipientStore = new LarkRecipientStore(
    process.env.LARK_CHAT_MAPPING_FILE || path.join(process.cwd(), 'output', 'lark-chat-mapping.json')
  );

  private isDuplicateEvent(eventId: string): boolean {
    const now = Date.now();
    for (const [id, expiresAt] of this.recentEventIds.entries()) {
      if (expiresAt <= now) {
        this.recentEventIds.delete(id);
      }
    }

    const existing = this.recentEventIds.get(eventId);
    if (existing && existing > now) {
      return true;
    }

    this.recentEventIds.set(eventId, now + this.eventDedupTtlMs);
    return false;
  }

  /**
   * 获取飞书/LarkOAuth授权URL
   * Get Lark OAuth authorization URL
   */
  get authorizeUrl() {
    return larkService.authorizeUrl;
  }

  /**
   * 发送消息到飞书/Lark聊天
   * Send message to Lark chat
   * @param chatId 飞书/Lark聊天ID / Lark chat ID
   * @param message 消息内容 / Message content
   * @returns 包含消息ID的对象 / Object containing message ID
   */
  async sendMessage(chatId: string, message: Message): Promise<{ messageId: string }> {
    // 如果消息不是字符串，转换为Markdown格式
    // If message is not string, convert to Markdown format
    if (typeof message !== 'string') {
      message = parseMessages2Markdown(message);
    }

    const { message_id } = await larkService.sendCardMessage(chatId, generateLarkCardMessage(message));
    return { messageId: message_id };
  }

  /**
   * 更新已发送的飞书/Lark消息
   * Update sent Lark message
   * @param messageId 消息ID / Message ID
   * @param message 新的消息内容 / New message content
   */
  async updateMessage(messageId: string, message: Message): Promise<void> {
    if (typeof message !== 'string') {
      message = parseMessages2Markdown(message);
    }
    return await larkService.updateCardMessage(messageId, generateLarkCardMessage(message));
  }

  /**
   * 注册OAuth授权回调处理器
   * Register OAuth authorization callback handler
   * @param app Express应用实例 / Express application instance
   * @param onAuth 授权完成回调函数 / Authorization completion callback function
   */
  async registerAuthCallback(app: Express, onAuth: (authInfo: AuthInfo) => Promise<void>) {
    // 注册OAuth回调路由
    // Register OAuth callback route
    app.use(config.lark.callbackPath, async (req: Request, res: Response): Promise<void> => {
      try {
        // 从查询参数中获取授权码
        // Get authorization code from query parameters
        const code = req.query.code as string;
        if (!code) {
          res.status(400).end('授权码不能为空');
          return;
        }

        // 使用授权码获取用户访问令牌
        // Use authorization code to get user access token
        const authToken = await larkService.getUserAccessToken(code);

        // 使用访问令牌获取用户信息
        // Use access token to get user information
        const userInfo = await larkService.getUserInfo(authToken.access_token);

        // 检查是否成功获取用户OpenID
        // Check if user OpenID is successfully obtained
        if (!userInfo.data?.open_id) {
          res.status(500).end('登录失败');
          return;
        }

        // 调用授权完成回调，传递认证信息
        // Call authorization completion callback with auth info
        await onAuth({
          userId: userInfo.data?.open_id,
          accessToken: authToken.access_token,
          refreshToken: authToken.refresh_token,
          expiresAt: authToken.expires_in * 1000 + new Date().getTime(),
          refreshTokenExpiresAt: authToken.refresh_token_expires_in
            ? authToken.refresh_token_expires_in * 1000 + new Date().getTime()
            : undefined,
        });

        // 重定向到成功页面
        // Redirect to success page
        res.redirect('/auth.html');
      } catch (error) {
        console.error('处理授权回调时出错:', error);
        res.status(500).end('处理授权回调时出错');
      }
    });
  }

  protected getLarkEventDispatcher(
    onMessage: (userId: string, chatId: string, message: IncomingChatMessage) => Promise<void>
  ) {
    return new Lark.EventDispatcher({}).register({
      // 注册即时消息接收事件处理器
      // Register IM message receive event handler
      'im.message.receive_v1': event => {
        (async () => {
          const messageEvent = event as any;
          const eventId = String(messageEvent?.header?.event_id || messageEvent?.event_id || '');
          if (eventId && this.isDuplicateEvent(eventId)) {
            return;
          }

          // 提取消息相关信息
          // Extract message related information
          const userId = messageEvent.sender?.sender_id?.open_id || '';
          const chatId = messageEvent.message.chat_id || '';
          const messageType = messageEvent.message?.message_type || '';
          const mentionNames = Array.isArray(messageEvent.message?.mentions)
            ? messageEvent.message.mentions
                .map((item: { id?: { open_id?: string }; name?: string }) =>
                  item?.id?.open_id === userId ? item.name?.trim() : ''
                )
                .filter(Boolean)
            : [];
          const observedName = mentionNames.length > 0 ? mentionNames[0] : undefined;

          if (userId) {
            this.recipientStore.observeMessage({
              openId: userId,
              chatId,
              name: observedName,
            });
          }

          // 只处理文本、富文本和图片消息
          // Only handle text, post, and image messages
          if (messageType !== 'text' && messageType !== 'post' && messageType !== 'image') {
            await larkService.sendTextMessage(chatId, '请发送文本、富文本或图片消息');
            return;
          }

          const incomingMessage = parseIncomingChatMessage(messageEvent);
          if (!incomingMessage || (!incomingMessage.text && incomingMessage.imageKeys.length === 0)) {
            return;
          }

          // 调用消息处理回调
          // Call message processing callback
          await onMessage(userId, chatId, incomingMessage);
        })();
      },
    });
  }

  /**
   * 注册消息接收事件监听器
   * Register message receive event listener
   * @param _app Express应用实例（未使用，飞书/Lark使用WebSocket连接）/ Express app instance (unused, Lark uses WebSocket)
   * @param onMessage 消息处理回调函数 / Message processing callback function
   */
  async registerMessageReceiveEvent(
    _app: Express,
    onMessage: (userId: string, chatId: string, message: IncomingChatMessage) => Promise<void>
  ) {
    const dispatcher = this.getLarkEventDispatcher(onMessage);

    // 启动飞书/LarkWebSocket客户端监听事件
    // Start Lark WebSocket client to listen for events
    larkService.larkWsClient.start({ eventDispatcher: dispatcher });
  }
}

export class LarkWebhookChatProvider extends LarkChatProvider {
  async registerMessageReceiveEvent(
    app: Express,
    onMessage: (userId: string, chatId: string, message: IncomingChatMessage) => Promise<void>
  ) {
    const dispatcher = this.getLarkEventDispatcher(onMessage);
    app.use('/webhook/event', Lark.adaptExpress(dispatcher, { autoChallenge: true }));
  }
}
