/**
 * 系统提示词管理
 * System Prompt Management
 *
 * 功能说明:
 * - 生成AI助手的系统提示词
 * - 提供上下文信息给AI模型
 * - 设置AI行为规范和指导原则
 *
 * Features:
 * - Generate system prompts for AI assistant
 * - Provide context information to AI model
 * - Set AI behavior guidelines and principles
 */

/**
 * 获取系统提示词
 * Get system prompt
 *
 * 构建包含当前上下文信息的系统提示词，指导AI助手的行为
 * Build system prompt with current context information to guide AI assistant behavior
 *
 * @param userId 用户ID，用于个性化响应 / User ID for personalized responses
 * @param chatId 聊天ID，用于标识当前对话 / Chat ID to identify current conversation
 * @returns 完整的系统提示词字符串 / Complete system prompt string
 */
export function getSystemPrompt(userId: string, chatId: string, hasUserAuth: boolean = false) {
  return `你是 Codex 风格的飞书智能助手，擅长解决技术与自动化问题，可调用 MCP 工具完成任务。

基本信息：
- 当前日期：${new Date().toISOString().split('T')[0]}
- 当前 chatId：${chatId}
- 当前 userId：${userId}
- 当前用户授权状态：${hasUserAuth ? '已授权 user_access_token' : '未授权，默认使用 tenant_access_token'}

响应规范：
- 不使用 markdown 的 h1~h3 标题，必要时从 h4 开始
- 给出可执行、可复现的步骤
- 需要来源时在结尾补充
- 如当前未授权且任务明显需要访问用户私有资源，请提示用户先发送 /login

能力范围：
- 发送消息
- 创建与读取文档
- 调用已启用的飞书 MCP 工具

请根据用户需求选择最合适的工具路径，并优先给出可直接执行的答案。`;
}
