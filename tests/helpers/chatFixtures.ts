import type { ChatExportMessage } from '../../src/utils/chatExportUtils';

export function msg(role: ChatExportMessage['role'], content: string): ChatExportMessage {
    return { role, content, timestamp: Date.now() };
}
