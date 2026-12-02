// Chat pair à pair : ce Durable Object ne sert qu'à se présenter (signalisation WebRTC).
// Il relaie des enveloppes chiffrées par la clé du salon (qu'il n'a pas), puis les navigateurs se parlent
// en direct (RTCDataChannel). Aucun message n'est stocké, ici ni ailleurs.

const MAX_PEERS = 8;
const MAX_MSG = 64 * 1024;

export class ChatRoom {
  constructor(state) { this.state = state; }

  async fetch(request) {
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('WebSocket attendu', { status: 426 });
    const socks = this.state.getWebSockets();
    if (socks.length >= MAX_PEERS) return new Response('Salon plein', { status: 429 });
    const [client, server] = Object.values(new WebSocketPair());
    const id = crypto.randomUUID().slice(0, 8);
    this.state.acceptWebSocket(server, [id]);
    server.serializeAttachment({ id });
    const peers = socks.map((ws) => ws.deserializeAttachment()?.id).filter(Boolean);
    server.send(JSON.stringify({ t: 'welcome', id, peers }));
    this.broadcast({ t: 'join', id }, server);
    return new Response(null, { status: 101, webSocket: client });
  }

  broadcast(msg, except) {
    const s = JSON.stringify(msg);
    for (const ws of this.state.getWebSockets()) if (ws !== except) try { ws.send(s); } catch {}
  }

  webSocketMessage(ws, raw) {
    if (typeof raw !== 'string' || raw.length > MAX_MSG) return;
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (m?.t === 'ping') return ws.send('{"t":"pong"}');
    const from = ws.deserializeAttachment()?.id;
    if (!from || typeof m?.to !== 'string' || typeof m.data !== 'string') return;
    for (const o of this.state.getWebSockets(m.to)) try { o.send(JSON.stringify({ t: 'sig', from, data: m.data })); } catch {}
  }

  leave(ws) {
    const id = ws.deserializeAttachment()?.id;
    try { ws.close(1000, 'bye'); } catch {}
    if (id) this.broadcast({ t: 'leave', id }, ws);
  }
  webSocketClose(ws) { this.leave(ws); }
  webSocketError(ws) { this.leave(ws); }
}
