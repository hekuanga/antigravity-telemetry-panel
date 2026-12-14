export interface HostContext {
  theme?: 'light' | 'dark';
  styles?: {
    variables?: Record<string, string | undefined>;
  };
  containerDimensions?: {
    width?: number;
    maxWidth?: number;
    height?: number;
    maxHeight?: number;
  };
}

export interface ToolCallResult {
  content?: unknown[];
  structuredContent?: unknown;
  isError?: boolean;
}

const PROTOCOL_VERSION = '2026-01-26';

export function applyDocumentTheme(theme: 'light' | 'dark'): void {
  const root = document.documentElement;
  root.setAttribute('data-theme', theme);
  root.style.colorScheme = theme;
}

export function applyHostStyleVariables(
  variables: Record<string, string | undefined>,
  target: HTMLElement = document.documentElement,
): void {
  for (const [k, v] of Object.entries(variables)) {
    if (v !== undefined) target.style.setProperty(k, v);
  }
}

interface PendingReq {
  resolve: (val: unknown) => void;
  reject: (err: Error) => void;
  timer: number | null;
}

export interface ToolInputNotification {
  arguments?: Record<string, unknown>;
}

export class App {
  ontoolinput?: (input: ToolInputNotification) => void;
  ontoolresult?: (result: ToolCallResult) => void;
  onhostcontextchanged?: (ctx: Partial<HostContext>) => void;
  onteardown?: () => void;

  private hostContext: HostContext | undefined;
  private hostCapabilities: Record<string, unknown> | undefined;
  private nextId = 1;
  private pending = new Map<number | string, PendingReq>();
  private stopResize: (() => void) | null = null;
  private listening = false;
  private destroyed = false;

  constructor(
    private readonly appInfo: { name: string; version: string },
    private readonly appCapabilities: Record<string, unknown> = {},
    private readonly options: { autoResize?: boolean } = { autoResize: true },
  ) {}

  getHostContext(): HostContext | undefined {
    return this.hostContext;
  }

  getHostCapabilities(): Record<string, unknown> | undefined {
    return this.hostCapabilities;
  }

  private post(payload: unknown): void {
    window.parent.postMessage(payload, '*');
  }

  private handleMessage = (ev: MessageEvent): void => {
    if (ev.source !== window.parent) return;
    const msg = ev.data as Record<string, unknown> | null;
    if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0') return;

    const id = msg.id as number | string | undefined;
    if (id !== undefined && ('result' in msg || 'error' in msg)) {
      const entry = this.pending.get(id);
      if (!entry) return;
      this.pending.delete(id);
      if (entry.timer !== null) window.clearTimeout(entry.timer);
      if (msg.error && typeof msg.error === 'object') {
        const errObj = msg.error as { message?: unknown };
        entry.reject(new Error(String(errObj.message || 'MCP RPC error')));
      } else {
        entry.resolve(msg.result);
      }
      return;
    }

    const method = msg.method;
    if (typeof method !== 'string') return;
    const params = (msg.params && typeof msg.params === 'object' ? msg.params : {}) as Record<string, unknown>;

    if (id !== undefined) {
      if (method === 'ping') {
        this.post({ jsonrpc: '2.0', id, result: {} });
      } else if (method === 'ui/resource-teardown') {
        try {
          this.onteardown?.();
        } finally {
          this.destroy();
          this.post({ jsonrpc: '2.0', id, result: {} });
        }
      } else {
        this.post({
          jsonrpc: '2.0',
          id,
          error: { code: -32601, message: `Method not found: ${method}` },
        });
      }
      return;
    }

    if (method === 'ui/notifications/tool-input') {
      this.ontoolinput?.(params as ToolInputNotification);
    } else if (method === 'ui/notifications/tool-result') {
      this.ontoolresult?.(params as ToolCallResult);
    } else if (method === 'ui/notifications/host-context-changed') {
      this.hostContext = { ...(this.hostContext || {}), ...(params as HostContext) };
      this.onhostcontextchanged?.(params as Partial<HostContext>);
    }
  };

  private request<T>(method: string, params: Record<string, unknown>, timeoutMs = 30000): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer =
        timeoutMs > 0
          ? window.setTimeout(() => {
              this.pending.delete(id);
              reject(new Error(`Request timed out: ${method}`));
            }, timeoutMs)
          : null;
      this.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
        timer,
      });
      this.post({ jsonrpc: '2.0', id, method, params });
    });
  }

  private setupSizeChangedNotifications(): () => void {
    let scheduled = false;
    let lastW = 0;
    let lastH = 0;
    const measureAndSend = (): void => {
      if (scheduled) return;
      scheduled = true;
      window.requestAnimationFrame(() => {
        scheduled = false;
        const root = document.documentElement;
        const prevH = root.style.height;
        root.style.height = 'max-content';
        const h = Math.ceil(root.getBoundingClientRect().height);
        root.style.height = prevH;
        const w = Math.ceil(window.innerWidth);
        if (w !== lastW || h !== lastH) {
          lastW = w;
          lastH = h;
          this.post({
            jsonrpc: '2.0',
            method: 'ui/notifications/size-changed',
            params: { width: w, height: h },
          });
        }
      });
    };
    measureAndSend();
    const ro = new ResizeObserver(measureAndSend);
    ro.observe(document.documentElement);
    if (document.body) ro.observe(document.body);
    return () => ro.disconnect();
  }

  destroy(): void {
    this.destroyed = true;
    if (this.stopResize) {
      this.stopResize();
      this.stopResize = null;
    }
    if (this.listening) {
      window.removeEventListener('message', this.handleMessage);
      this.listening = false;
    }
    for (const entry of this.pending.values()) {
      if (entry.timer !== null) window.clearTimeout(entry.timer);
      entry.reject(new Error('App destroyed'));
    }
    this.pending.clear();
  }

  async connect(): Promise<void> {
    if (this.destroyed) {
      throw new Error('App already destroyed');
    }
    if (!this.listening) {
      this.listening = true;
      window.addEventListener('message', this.handleMessage);
    }
    const res = await this.request<{
      hostContext?: HostContext;
      hostCapabilities?: Record<string, unknown>;
    }>(
      'ui/initialize',
      {
        appCapabilities: this.appCapabilities,
        appInfo: this.appInfo,
        protocolVersion: PROTOCOL_VERSION,
      },
      0,
    );
    this.hostContext = res?.hostContext;
    this.hostCapabilities = res?.hostCapabilities;
    this.post({ jsonrpc: '2.0', method: 'ui/notifications/initialized' });
    if (this.options.autoResize !== false && !this.stopResize) {
      this.stopResize = this.setupSizeChangedNotifications();
    }
  }

  async callServerTool(params: {
    name: string;
    arguments?: Record<string, unknown>;
  }): Promise<ToolCallResult> {
    return await this.request<ToolCallResult>('tools/call', params as unknown as Record<string, unknown>, 60000);
  }
}
