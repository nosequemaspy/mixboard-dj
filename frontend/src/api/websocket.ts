type EventHandler = (data: any) => void;
type ConnectionHandler = (connected: boolean) => void;

class WSClient {
  private ws: WebSocket | null = null;
  private handlers: Map<string, Set<EventHandler>> = new Map();
  private connectionHandlers: Set<ConnectionHandler> = new Set();
  private reconnectTimer: number | null = null;
  private reconnectAttempts = 0;
  private maxReconnectDelay = 30000;
  private pendingMessages: Array<{ event: string; data: any; timestamp: number }> = [];
  clientId: string | null = null;

  connect() {
    // Clear any pending reconnect
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${protocol}//${window.location.host}/ws`;

    try {
      this.ws = new WebSocket(url);
    } catch {
      this.scheduleReconnect();
      return;
    }

    this.ws.onopen = () => {
      // Filter out stale messages (> 3s old) before flushing
      const now = Date.now();
      const fresh = this.pendingMessages.filter(msg => now - msg.timestamp < 3000);
      for (const msg of fresh) {
        this.ws!.send(JSON.stringify({ event: msg.event, data: msg.data }));
      }
      this.pendingMessages = [];

      const wasReconnect = this.reconnectAttempts > 0;
      this.reconnectAttempts = 0;

      // Notify connection observers
      this.connectionHandlers.forEach(h => h(true));

      if (wasReconnect) {
        const handlers = this.handlers.get('_reconnect');
        if (handlers) handlers.forEach(h => h({}));
      }
    };

    this.ws.onmessage = (event) => {
      try {
        const { event: eventName, data } = JSON.parse(event.data);
        if (eventName === 'client_id') {
          this.clientId = data.client_id;
        }
        const handlers = this.handlers.get(eventName);
        if (handlers) {
          handlers.forEach(handler => handler(data));
        }
      } catch { /* ignore parse errors */ }
    };

    this.ws.onclose = () => {
      this.ws = null;
      this.connectionHandlers.forEach(h => h(false));
      this.scheduleReconnect();
    };

    this.ws.onerror = () => {
      this.ws?.close();
    };
  }

  private scheduleReconnect() {
    // Exponential backoff: 1s, 2s, 4s, 8s, ... up to maxReconnectDelay
    const delay = Math.min(1000 * Math.pow(2, this.reconnectAttempts), this.maxReconnectDelay);
    this.reconnectAttempts++;
    this.reconnectTimer = window.setTimeout(() => this.connect(), delay);
  }

  send(event: string, data: any) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ event, data }));
    } else {
      // Buffer message to send when connection opens (with timestamp for staleness check)
      this.pendingMessages.push({ event, data, timestamp: Date.now() });
    }
  }

  on(event: string, handler: EventHandler) {
    if (!this.handlers.has(event)) {
      this.handlers.set(event, new Set());
    }
    this.handlers.get(event)!.add(handler);
    return () => this.handlers.get(event)?.delete(handler);
  }

  isConnected(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  onConnectionChange(handler: ConnectionHandler): () => void {
    this.connectionHandlers.add(handler);
    return () => this.connectionHandlers.delete(handler);
  }

  disconnect() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.reconnectAttempts = 0;
    this.pendingMessages = [];
    if (this.ws) {
      // Remove handlers before closing to prevent reconnect
      this.ws.onclose = null;
      this.ws.onerror = null;
      this.ws.close();
      this.ws = null;
    }
  }
}

export const wsClient = new WSClient();
