// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {BrowserContext, Page} from '@playwright/test';

// Wraps window.WebSocket before the app loads so a test can drop the Mattermost
// WebSocket and bring it back, leaving LiveKit's socket alone. Once dropped, the
// reconnect carries no connection_id or sequence_number, so the server can't replay
// the events sent while it was down, as after a server restart or a different HA node.
export async function installWebSocketControl(pageOrContext: Page | BrowserContext) {
    await pageOrContext.addInitScript(() => {
        const OriginalWebSocket = window.WebSocket;
        const isMattermostSocket = (url: string) => url.includes('/api/v4/websocket');
        const sockets: WebSocket[] = [];
        let blocked = false;
        let dropped = false;

        const control = {
            reconnects: 0,
            drop() {
                blocked = true;
                dropped = true;
                sockets.filter((ws) => ws.readyState === OriginalWebSocket.OPEN).forEach((ws) => ws.close());
            },
            restore() {
                blocked = false;
                window.dispatchEvent(new Event('online'));
            },
        };
        window.e2eWebSocket = control;

        window.WebSocket = new Proxy(OriginalWebSocket, {
            construct(WebSocketClass, args: ConstructorParameters<typeof WebSocket>) {
                const url = String(args[0]);
                if (!isMattermostSocket(url)) {
                    return new WebSocketClass(...args);
                }
                if (blocked) {
                    return new WebSocketClass('ws://127.0.0.1:1/blocked');
                }
                if (!dropped) {
                    const ws = new WebSocketClass(...args);
                    sockets.push(ws);
                    return ws;
                }

                const freshURL = url.replace(/connection_id=[^&]*/, 'connection_id=').replace(/sequence_number=[^&]*/, 'sequence_number=0');
                const ws = new WebSocketClass(freshURL, args[1]);
                ws.addEventListener('open', () => {
                    control.reconnects++;
                });
                sockets.push(ws);
                return ws;
            },
        });
    });
}

export async function dropWebSocket(page: Page) {
    await page.evaluate(() => window.e2eWebSocket?.drop());
}

export async function restoreWebSocket(page: Page) {
    const reconnects = await page.evaluate(() => window.e2eWebSocket?.reconnects ?? 0);
    await page.evaluate(() => window.e2eWebSocket?.restore());
    await page.waitForFunction((count) => (window.e2eWebSocket?.reconnects ?? 0) > count, reconnects, {timeout: 30000});
}
