'use client';

import React, { useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

const CLIENT_CONFIGURATION = {
  url: 'https://YOUR_DOMAIN/mcp',
  headers: {
    Authorization: 'Bearer YOUR_FORMESH_MCP_TOKEN',
  },
};

export const MCPConnectionManager: React.FC = () => {
  const [open, setOpen] = useState(false);
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'error'>('idle');

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(CLIENT_CONFIGURATION, null, 2));
      setCopyStatus('copied');
    } catch {
      setCopyStatus('error');
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button
        id="btn-header-mcp"
        type="button"
        variant="outline"
        size="sm"
        className="h-6 px-2.5 rounded-full border-[hsl(var(--border))] bg-[hsl(var(--surface-2))] text-[10px] font-semibold text-zinc-300 hover:text-white"
        aria-label="Open MCP connection guide"
        aria-haspopup="dialog"
        onClick={() => { setOpen(true); setCopyStatus('idle'); }}
      >
        MCP
      </Button>
      <DialogContent className="w-[min(94vw,620px)] max-h-[85dvh] overflow-y-auto border-white/[0.12] bg-[hsl(var(--surface-1))] text-zinc-100">
        <DialogHeader>
          <DialogTitle className="text-base font-bold text-white">MCP Connection Guide</DialogTitle>
          <DialogDescription className="text-xs text-zinc-400">
            Connect an MCP-compatible client to your self-hosted ForMesh3D server.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 text-xs text-zinc-300">
          <section className="space-y-1.5">
            <h3 className="font-semibold text-white">1. Enable the server</h3>
            <p>Generate one personal token on the ForMesh3D host and add the settings to the root .env file.</p>
            <pre className="overflow-x-auto rounded-lg border border-white/[0.08] bg-black/40 p-3 text-[11px] leading-relaxed text-emerald-200">{`FORMESH_MCP_ENABLED=true
FORMESH_MCP_TOKEN=<your-generated-token>
FORMESH_MCP_HOST=0.0.0.0
FORMESH_MCP_PORT=8765
FORMESH_MCP_ALLOWED_HOSTS=localhost,127.0.0.1,your-domain.example`}</pre>
            <p className="text-zinc-400">Generate a token with <code className="text-zinc-200">python -c "import secrets; print(secrets.token_urlsafe(32))"</code>.</p>
          </section>

          <section className="space-y-1.5">
            <h3 className="font-semibold text-white">2. Start ForMesh3D</h3>
            <pre className="rounded-lg border border-white/[0.08] bg-black/40 p-3 text-[11px] text-emerald-200">bash scripts/start.sh</pre>
            <p className="text-zinc-400">MCP starts as a separate process only when enabled. Its failure does not stop the API or UI.</p>
          </section>

          <section className="space-y-1.5">
            <h3 className="font-semibold text-white">3. Configure your MCP client</h3>
            <p>Use your HTTPS reverse-proxy URL and set the token as an Authorization header. Replace both placeholders.</p>
            <pre className="overflow-x-auto rounded-lg border border-white/[0.08] bg-black/40 p-3 text-[11px] leading-relaxed text-emerald-200">{JSON.stringify(CLIENT_CONFIGURATION, null, 2)}</pre>
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" size="sm" variant="outline" onClick={handleCopy}>Copy example configuration</Button>
              {copyStatus === 'copied' && <span role="status" className="text-emerald-300">Copied</span>}
              {copyStatus === 'error' && <span role="status" className="text-amber-300">Clipboard unavailable. Select the example manually.</span>}
            </div>
          </section>

          <section className="space-y-1.5 rounded-lg border border-amber-400/20 bg-amber-400/[0.05] p-3">
            <h3 className="font-semibold text-amber-200">Remote access safety</h3>
            <p>Use HTTPS for remote connections. Keep the raw port 8765 private; expose it only through a trusted TLS reverse proxy. Never paste the token into a URL or chat message.</p>
          </section>
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => setOpen(false)}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
