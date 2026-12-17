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
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'error'>('idle');
  const [configCopyStatus, setConfigCopyStatus] = useState<'idle' | 'copied' | 'error'>('idle');
  const actionLock = useRef(false);
  const dialogOpenRef = useRef(false);
  const dialogSessionRef = useRef(0);

  const refreshStatus = async () => {
    setPhase('loading');
    setMessage(null);
    setToken(null);
    setCopyStatus('idle');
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
      setCopyStatus('idle');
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
    setCopyStatus('idle');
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

  const handleCopyToken = async () => {
    if (!token) return;
    try {
      await navigator.clipboard.writeText(token);
      setCopyStatus('copied');
    } catch {
      setCopyStatus('error');
    }
  };

  const mcpUrl = typeof window !== 'undefined' ? `${window.location.origin}/mcp` : 'https://YOUR_DOMAIN/mcp';
  const maskToken = (value: string) => `${value.slice(0, 4)}${'*'.repeat(Math.min(16, Math.max(0, value.length - 4)))}`;
  const displayConfig = JSON.stringify(
    {
      url: mcpUrl,
      headers: {
        Authorization: `Bearer ${token ? maskToken(token) : '<your-generated-token>'}`,
      },
    },
    null,
    2,
  );
  const copyConfig = JSON.stringify(
    {
      url: mcpUrl,
      headers: {
        Authorization: `Bearer ${token ?? '<your-generated-token>'}`,
      },
    },
    null,
    2,
  );

  const handleCopyConfig = async () => {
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
        aria-label="Open MCP connection manager"
        aria-haspopup="dialog"
        onClick={() => handleOpenChange(true)}
      >
        MCP
      </Button>
      <DialogContent className="w-[min(94vw,620px)] max-h-[85dvh] overflow-y-auto border-border bg-[hsl(var(--surface-1))] text-[hsl(var(--foreground))]">
        <DialogHeader>
          <DialogTitle className="text-base font-bold text-white">MCP Connection</DialogTitle>
          <DialogDescription className="text-xs text-[hsl(var(--muted-foreground))]">
            Manage the single Bearer token used by MCP-compatible clients.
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
                <p className="font-semibold text-[hsl(var(--status-success))]">Your new token — copy it now</p>
                <p className="text-[hsl(var(--muted-foreground))]">For security, this value is shown only until you close this card. It cannot be retrieved later.</p>
                <code className="block break-all rounded bg-black/40 p-3 text-[11px] text-[hsl(var(--status-success))]">{maskToken(token)}</code>
                <div className="flex flex-wrap items-center gap-2">
                  <Button type="button" size="sm" onClick={handleCopyToken}>
                    <ActionSwapBlurText value={copyStatus === 'copied' ? 'copied' : 'copy'}>
                      {copyStatus === 'copied' ? 'Copied' : 'Copy token'}
                    </ActionSwapBlurText>
                  </Button>
                  {copyStatus === 'copied' && <span role="status" className="text-[hsl(var(--status-success))]">Copied</span>}
                  {copyStatus === 'error' && <span role="status" className="text-[hsl(var(--status-warning))]">Clipboard unavailable. Copy the token manually before closing.</span>}
                </div>
              </div>
            )}
          </section>

          <section className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-semibold text-white">MCP client configuration</h3>
              <div className="flex items-center gap-2">
                {configCopyStatus === 'copied' && <span role="status" className="text-[11px] text-[hsl(var(--status-success))]">Copied</span>}
                {configCopyStatus === 'error' && <span role="status" className="text-[11px] text-[hsl(var(--status-warning))]">Copy failed</span>}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-6 px-2 text-[10px]"
                  onClick={handleCopyConfig}
                >
                  <ActionSwapBlurText value={configCopyStatus === 'copied' ? 'copied' : 'copy'}>
                    {configCopyStatus === 'copied' ? 'Copied' : 'Copy'}
                  </ActionSwapBlurText>
                </Button>
              </div>
            </div>
            <p>Use your server's HTTPS URL and send the generated token as a Bearer authorization header.</p>
            <pre className="whitespace-pre-wrap break-all rounded-lg border border-border bg-black/40 p-3 text-[11px] leading-relaxed text-[hsl(var(--status-success))]">{displayConfig}</pre>
            <p className="text-[hsl(var(--muted-foreground))]">Unauthenticated or invalid requests to <code>/mcp</code> return 404. Use HTTPS through a trusted reverse proxy for remote clients.</p>
            <p className="text-[hsl(var(--status-warning))]">This is a personal-use manager, not a login boundary. Anyone who can reach the ForMesh3D web UI can generate or rotate this token. Keep the web UI private.</p>
          </section>

          <section className="space-y-1.5">
            <h3 className="font-semibold text-white">Runtime</h3>
            <p>The token is stored in the project root <code>.env</code>. Rotation takes effect on the next MCP request; the previous token is rejected immediately.</p>
            <pre className="rounded-lg border border-border bg-black/40 p-3 text-[11px] text-[hsl(var(--status-success))]">bash scripts/start.sh</pre>
          </section>
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => handleOpenChange(false)}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
