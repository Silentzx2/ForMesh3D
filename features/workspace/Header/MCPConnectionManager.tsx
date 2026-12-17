'use client';

import React, { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { ActionSwapBlurText } from '@/components/motion/action-swap-blur';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

type Phase = 'idle' | 'loading' | 'ready' | 'mutating' | 'error';

export const MCPConnectionManager: React.FC = () => {
  const [open, setOpen] = useState(false);
  const [phase, setPhase] = useState<Phase>('idle');
  const [configured, setConfigured] = useState(false);
  const [token, setToken] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [configCopyStatus, setConfigCopyStatus] = useState<'idle' | 'copied' | 'error'>('idle');
  const actionLock = useRef(false);
  const dialogOpenRef = useRef(false);
  const dialogSessionRef = useRef(0);

  const refreshStatus = async () => {
    setPhase('loading');
    setMessage(null);
    setToken(null);
    setConfigCopyStatus('idle');
    try {
      const response = await fetch('/api/mcp/token', {
        method: 'GET',
        cache: 'no-store',
        headers: { Accept: 'application/json' },
      });
      const result = await response.json();
      if (!response.ok || typeof result.configured !== 'boolean') {
        throw new Error(result.message || 'Unable to read MCP token status.');
      }
      setConfigured(result.configured);
      setPhase('ready');
    } catch (error) {
      setPhase('error');
      setMessage(error instanceof Error ? error.message : 'Unable to read MCP token status.');
    }
  };

  const handleOpenChange = (nextOpen: boolean) => {
    dialogSessionRef.current += 1;
    dialogOpenRef.current = nextOpen;
    setOpen(nextOpen);
    if (!nextOpen) {
      // Never retain a plaintext token after the dialog is dismissed.
      setToken(null);
      setConfigCopyStatus('idle');
      setMessage(null);
      setPhase('idle');
      return;
    }
    void refreshStatus();
  };

  const handleTokenAction = async () => {
    if (actionLock.current || phase === 'mutating' || phase === 'loading') return;
    actionLock.current = true;
    const actionSession = dialogSessionRef.current;
    setPhase('mutating');
    setMessage(null);
    setToken(null);
    setConfigCopyStatus('idle');
    try {
      const response = await fetch('/api/mcp/token', {
        method: 'POST',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ action: configured ? 'rotate' : 'generate' }),
      });
      const result = await response.json();
      if (!response.ok || typeof result.token !== 'string' || result.token.length < 32) {
        throw new Error(result.message || 'MCP token update failed.');
      }
      setConfigured(true);
      // A slow response must not repopulate plaintext state after the dialog closed.
      if (dialogOpenRef.current && dialogSessionRef.current === actionSession) {
        setToken(result.token);
      }
      setPhase('ready');
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'MCP token update failed.';
      try {
        const statusResponse = await fetch('/api/mcp/token', { cache: 'no-store' });
        const status = await statusResponse.json();
        if (statusResponse.ok && typeof status.configured === 'boolean') {
          setConfigured(status.configured);
        }
      } catch {
        // Preserve the mutation error; a later reopen will refresh status.
      }
      setPhase('error');
      setMessage(errorMessage);
    } finally {
      actionLock.current = false;
    }
  };

  const mcpUrl = typeof window !== 'undefined' ? `${window.location.origin}/mcp` : 'https://YOUR_DOMAIN/mcp';
  const maskToken = (value: string) => `${value.slice(0, 4)}${'*'.repeat(Math.min(16, Math.max(0, value.length - 4)))}`;
  const makeClientConfig = (value: string) => JSON.stringify(
    {
      mcpServers: {
        formesh3d: {
          url: mcpUrl,
          headers: { Authorization: `Bearer ${value}` },
        },
      },
    },
    null,
    2,
  );
  const displayConfig = makeClientConfig(token ? maskToken(token) : '<generate-token-first>');
  const copyConfig = token ? makeClientConfig(token) : null;

  const handleCopyConfig = async () => {
    if (!copyConfig) return;
    try {
      await navigator.clipboard.writeText(copyConfig);
      setConfigCopyStatus('copied');
    } catch {
      setConfigCopyStatus('error');
    }
  };

  const busy = phase === 'loading' || phase === 'mutating';

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <Button
        id="btn-header-mcp"
        type="button"
        variant="outline"
        size="sm"
        className="h-6 px-2.5 rounded-full border-[hsl(var(--border))] bg-[hsl(var(--surface-2))] text-[10px] font-semibold text-[hsl(var(--muted-foreground))] hover:text-white"
        aria-label="Open AI agent connection settings"
        aria-haspopup="dialog"
        onClick={() => handleOpenChange(true)}
      >
        Connect
      </Button>
      <DialogContent className="w-[min(94vw,620px)] max-h-[85dvh] overflow-y-auto border-border bg-[hsl(var(--surface-1))] text-[hsl(var(--foreground))]">
        <DialogHeader>
          <DialogTitle className="text-base font-bold text-white">Connect AI Agent</DialogTitle>
          <DialogDescription className="text-xs text-[hsl(var(--muted-foreground))]">
            Generate a connection token and copy the MCP.json configuration for your AI agent.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 text-xs text-[hsl(var(--muted-foreground))]">
          <section className="space-y-2">
            {phase === 'loading' && <p role="status">Checking MCP token status…</p>}
            {phase === 'mutating' && <p role="status">Saving MCP token securely…</p>}
            {phase === 'ready' && !token && configured && (
              <p role="status">
                An MCP token is configured. The existing token cannot be displayed again. Rotate it to replace it.
              </p>
            )}
            {phase === 'ready' && !token && !configured && (
              <p role="status">
                No MCP token is configured. Generate one to enable authenticated access to <code>/mcp</code>.
              </p>
            )}
            {phase === 'error' && message && (
              <p role="alert" className="text-[hsl(var(--status-warning))]">{message}</p>
            )}

            {!token && phase !== 'loading' && phase !== 'mutating' && (
              <Button
                type="button"
                size="sm"
                variant={configured ? 'outline' : 'default'}
                disabled={busy}
                onClick={handleTokenAction}
              >
                {phase === 'error' ? 'Try again' : configured ? 'Rotate Token' : 'Generate Token'}
              </Button>
            )}

            {token && (
              <div className="space-y-2 rounded-lg border border-emerald-400/20 bg-[hsl(var(--status-success))]/[0.05] p-3">
                <p className="font-semibold text-[hsl(var(--status-success))]">Token generated — copy the MCP.json block now</p>
                <p className="text-[hsl(var(--muted-foreground))]">For security, this value is shown only until you close this card. It cannot be retrieved later.</p>
                <code className="block break-all rounded bg-black/40 p-3 text-[11px] text-[hsl(var(--status-success))]">{maskToken(token)}</code>
                <p>Copy the MCP.json configuration below before closing this dialog. The token is shown only once.</p>
              </div>
            )}
          </section>

          <section className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-semibold text-white">MCP.json configuration</h3>
              <div className="flex items-center gap-2">
                {configCopyStatus === 'copied' && <span role="status" className="text-[11px] text-[hsl(var(--status-success))]">Copied</span>}
                {configCopyStatus === 'error' && <span role="status" className="text-[11px] text-[hsl(var(--status-warning))]">Copy failed</span>}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-6 px-2 text-[10px]"
                  disabled={!token || busy}
                  onClick={handleCopyConfig}
                >
                  <ActionSwapBlurText value={configCopyStatus === 'copied' ? 'copied' : 'copy'}>
                    {configCopyStatus === 'copied' ? 'Copied' : 'Copy MCP.json'}
                  </ActionSwapBlurText>
                </Button>
              </div>
            </div>
            <p>Paste this block into your AI client's <code>mcp.json</code>. Save the file, then restart or reload the AI agent.</p>
            <pre className="whitespace-pre-wrap break-all rounded-lg border border-border bg-black/40 p-3 text-[11px] leading-relaxed text-[hsl(var(--status-success))]">{displayConfig}</pre>
            <p className="text-[hsl(var(--muted-foreground))]">The client connects to this Studio domain at <code>/mcp</code>. The internal MCP port is never part of the client configuration.</p>
            <p className="text-[hsl(var(--status-warning))]">This is one personal server token, not separate user accounts. Anyone who can access the Studio UI can generate or rotate it; keep the UI private.</p>
          </section>

          <section className="space-y-1.5">
            <h3 className="font-semibold text-white">Finish setup</h3>
            <p>Paste the copied configuration into <code>mcp.json</code>, save it, and restart or reload your AI agent. You can also ask a trusted local AI agent to update that file and restart itself.</p>
            <p>To replace a token later, choose <strong>Rotate Token</strong>, copy the new MCP.json block, update the client file, and restart the agent. The previous token is rejected immediately.</p>
          </section>
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => handleOpenChange(false)}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
