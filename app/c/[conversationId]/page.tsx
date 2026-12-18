import { notFound } from 'next/navigation';
import { WorkspaceShell } from '@/features/workspace/WorkspaceShell';
import { isValidAgentConversationId } from '@/features/workspace/lib/workspaceRouteContract';

export default async function AgentConversationPage({
  params,
}: {
  params: Promise<{ conversationId: string }>;
}) {
  const { conversationId } = await params;
  if (!isValidAgentConversationId(conversationId)) notFound();
  return <WorkspaceShell />;
}
