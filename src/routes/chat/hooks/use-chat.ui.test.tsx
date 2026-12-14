import { act, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useChat } from './use-chat';

const { mocks, SocketFixture } = vi.hoisted(() => {
class SocketFixture extends EventTarget {
  static OPEN = 1;
  static CONNECTING = 0;
  static instances: SocketFixture[] = [];
  readyState = 0;
  send = vi.fn();
  close = vi.fn(() => {
    this.readyState = 3;
    this.dispatchEvent(new CloseEvent('close', { code: 1000 }));
  });
  constructor(public url: string) { super(); SocketFixture.instances.push(this); }
  open() { this.readyState = 1; this.dispatchEvent(new Event('open')); }
  message(value: unknown) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(value) })); }
}

return { SocketFixture, mocks: { connect: vi.fn(), create: vi.fn() } };
});
vi.mock('@/lib/api-client', () => ({ apiClient: { connectToAgent: mocks.connect, createAgentSession: mocks.create } }));
vi.mock('@/utils/logger', () => ({ logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('partysocket', () => ({ WebSocket: SocketFixture }));


let root: Root;
let container: HTMLDivElement;
let state: ReturnType<typeof useChat>;
function Harness({ debug }: { debug?: Parameters<typeof useChat>[0]['onDebugMessage'] }) {
  state = useChat({ chatId: 'existing-chat', query: null, onDebugMessage: debug });
  return null;
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  SocketFixture.instances = [];
  mocks.connect.mockReset().mockResolvedValue({ success: true, data: { websocketUrl: 'ws://fixture.invalid/chat' } });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
});

describe('chat connection lifecycle', () => {
  it('restores state once and uses current callbacks without reconnecting on rerenders', async () => {
    const firstDebug = vi.fn(), nextDebug = vi.fn();
    await act(async () => root.render(<StrictMode><Harness debug={firstDebug} /></StrictMode>));
    expect(mocks.connect).toHaveBeenCalledTimes(1);
    expect(SocketFixture.instances).toHaveLength(1);
    const socket = SocketFixture.instances[0];
    await act(async () => socket.open());
    const snapshot = { type: 'cf_agent_state', state: {
      query: 'Original query', templateDetails: { files: [{ filePath: 'index.ts', fileContents: 'original' }] },
    } };
    await act(async () => socket.message(snapshot));
    expect(state.bootstrapFiles).toHaveLength(1);
    expect(state.query).toBe('Original query');
    await act(async () => root.render(<StrictMode><Harness debug={nextDebug} /></StrictMode>));
    await act(async () => socket.message(snapshot));
    expect(state.bootstrapFiles).toHaveLength(1);
    await act(async () => socket.message({ type: 'fixture_event' }));
    expect(nextDebug).toHaveBeenCalledWith('websocket', 'fixture_event', expect.any(String), 'WebSocket', 'fixture_event', { type: 'fixture_event' });
    expect(firstDebug).not.toHaveBeenCalled();
    expect(mocks.connect).toHaveBeenCalledTimes(1);
    expect(SocketFixture.instances).toHaveLength(1);
    expect(socket.close).not.toHaveBeenCalled();
  });

  it('retries a failed socket and cancels pending retries when unmounted', async () => {
    await act(async () => root.render(<Harness />));
    const first = SocketFixture.instances[0];
    await act(async () => first.dispatchEvent(new Event('error')));
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(SocketFixture.instances).toHaveLength(2);
    await act(async () => SocketFixture.instances[1].dispatchEvent(new Event('error')));
    await act(async () => root.unmount());
    await act(async () => vi.advanceTimersByTimeAsync(60000));
    expect(SocketFixture.instances).toHaveLength(2);
  });
});
