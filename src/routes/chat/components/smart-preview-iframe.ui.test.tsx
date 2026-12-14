import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { WebSocket } from 'partysocket';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SmartPreviewIframe } from './smart-preview-iframe';

let root: Root;
let container: HTMLDivElement;
let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;
const url = 'https://preview.fixture.invalid';
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  fetchMock = vi.fn<typeof fetch>().mockRejectedValue(new Error('fixture unavailable'));
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.querySelectorAll('iframe').forEach(frame => frame.remove());
  vi.useRealTimers();
});

it('keeps retry backoff across rerenders and reports failure through the latest socket', async () => {
  const oldSocket = { readyState: WebSocket.OPEN, send: vi.fn() } as unknown as WebSocket;
  const newSocket = { readyState: WebSocket.OPEN, send: vi.fn() } as unknown as WebSocket;
  await act(async () => root.render(<SmartPreviewIframe src={url} webSocket={oldSocket} />));
  expect(fetchMock).toHaveBeenCalledTimes(1);
  await act(async () => root.render(<SmartPreviewIframe src={url} webSocket={newSocket} />));
  expect(fetchMock).toHaveBeenCalledTimes(1);
  for (let attempt = 0; attempt < 16; attempt++) {
    await act(async () => vi.advanceTimersByTimeAsync(Math.min(1000 * 2 ** attempt, 30000)));
  }
  expect(fetchMock).toHaveBeenCalledTimes(16);
  expect(oldSocket.send).not.toHaveBeenCalled();
  expect(newSocket.send).toHaveBeenCalledTimes(1);
  expect(JSON.parse(vi.mocked(newSocket.send).mock.calls[0][0] as string)).toMatchObject({ type: 'runtime_error_found', attemptsCount: 16, url });
});

it('does not schedule retries when a pending request fails after unmount', async () => {
  let reject!: (reason: Error) => void;
  fetchMock.mockImplementation(() => new Promise((_resolve, rejectRequest) => { reject = rejectRequest; }));
  await act(async () => root.render(<SmartPreviewIframe src={url} />));
  await act(async () => root.unmount());
  await act(async () => reject(new Error('late failure')));
  await act(async () => vi.advanceTimersByTimeAsync(120000));
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('ignores an old URL response after the preview source changes', async () => {
  let rejectOld!: (reason: Error) => void;
  fetchMock.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectOld = reject; }));
  await act(async () => root.render(<SmartPreviewIframe src={url} />));
  const nextUrl = `${url}/next`;
  await act(async () => root.render(<SmartPreviewIframe src={nextUrl} />));
  await act(async () => rejectOld(new Error('old preview failed')));
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(fetchMock.mock.calls.map(call => call[0])).toEqual([url, nextUrl, nextUrl]);
});

async function completeContentCheck() {
  const probe = document.querySelector('body > iframe') as HTMLIFrameElement;
  expect(probe).not.toBeNull();
  const content = document.implementation.createHTMLDocument('Fixture preview');
  content.body.innerHTML = '<main>Ready application</main>';
  Object.defineProperty(probe, 'contentDocument', { value: content });
  await act(async () => probe.dispatchEvent(new Event('load')));
  await act(async () => vi.advanceTimersByTimeAsync(1500));
}

it('refreshes once per deployment signal instead of reloading after every successful load', async () => {
  fetchMock.mockResolvedValue(new Response());
  await act(async () => root.render(<SmartPreviewIframe src={url} />));
  await completeContentCheck();
  expect(container.querySelector('iframe')?.src).toBe(`${url}/`);
  await act(async () => root.render(<SmartPreviewIframe src={url} shouldRefreshPreview />));
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  await completeContentCheck();
  await act(async () => vi.advanceTimersByTimeAsync(15000));
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(container.querySelector('iframe')?.src).toBe(`${url}/`);
});
