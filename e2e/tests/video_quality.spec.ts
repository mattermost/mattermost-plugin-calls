// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {expect, Page, test} from '@playwright/test';

import {apiSetEnableDMVideo} from '../config';
import {acquireLock, endDMCall, getUsernamesForTest, getUserStoragesForTest, releaseLock, startDMCall} from '../utils';

const userStorages = getUserStoragesForTest();
const usernames = getUsernamesForTest();

// The camera is captured and published as a single 720p layer (CAMERA_CAPTURE_DEFAULTS, CAMERA_PUBLISH_OPTIONS).
const camera720p = {width: 1280, height: 720};

// Larger than the camera so a share squeezed to a camera-sized or simulcast layer fails (MM-69110).
const shareSourceSize = {width: 1920, height: 1080};

test.describe('video quality in direct message calls', {tag: '@livekit'}, () => {
    test.use({storageState: userStorages[0]});

    // Encoding is CPU-bound, so these run one at a time to keep the encoder from scaling down under load.
    test.describe.configure({mode: 'serial'});

    let lockHeld = false;

    test.beforeEach(async () => {
        test.setTimeout(200000);
        await acquireLock('calls-config-lock');
        lockHeld = true;
        await apiSetEnableDMVideo(true);
    });

    // A test that timed out waiting for the lock must not release another worker's.
    test.afterEach(async () => {
        if (!lockHeld) {
            return;
        }
        try {
            await apiSetEnableDMVideo(false);
        } finally {
            lockHeld = false;
            releaseLock('calls-config-lock');
        }
    });

    test('camera video arrives at 720p in the widget and the call window', async ({page, browser}) => {
        const {caller, callee} = await startDMCall(page, browser);
        await caller.toggleCamera();

        await callee.expectRemoteVideoFrameSize('camera', camera720p);
        await callee.expectVideoElementSize(callee.widgetVideoTileOf(usernames[0]).locator('video'), camera720p);

        const calleePopout = await callee.openPopout();
        await calleePopout.expectRemoteVideoFrameSize('camera', camera720p);
        await calleePopout.expectVideoElementSize(calleePopout.page.getByTestId('calls-stage-other-slot').locator('video'), camera720p);

        await endDMCall(caller, callee);
    });

    test('screen share keeps its full resolution in the widget and the call window', async ({page, browser}) => {
        const {caller, callee} = await startDMCall(page, browser);
        await caller.toggleCamera();

        await stubDisplayMedia(caller.page, shareSourceSize);
        await caller.page.locator('#share-screen').click();
        await expect(callee.page.locator('#screen-player')).toBeVisible();

        await callee.expectRemoteVideoFrameSize('screen_share', shareSourceSize);
        await callee.expectVideoElementSize(callee.page.locator('#screen-player'), shareSourceSize);

        const calleePopout = await callee.openPopout();
        await calleePopout.expectRemoteVideoFrameSize('screen_share', shareSourceSize);
        await calleePopout.expectVideoElementSize(calleePopout.page.locator('#screen-player'), shareSourceSize);

        // The camera keeps its own 720p next to the share.
        await callee.expectRemoteVideoFrameSize('camera', camera720p);

        await endDMCall(caller, callee);
    });
});

// Replaces the screen picker with a canvas of a known size. Like a real screen it is mostly still:
// the page is drawn once and only a clock changes, so the encoder keeps sending frames without
// needing more bandwidth than a busy CI runner has. Repainting the whole frame every tick made
// LiveKit forward the half-size simulcast layer instead.
async function stubDisplayMedia(page: Page, size: {width: number, height: number}) {
    await page.evaluate(({width, height}) => {
        navigator.mediaDevices.getDisplayMedia = async () => {
            const canvas = document.createElement('canvas');
            canvas.width = width;
            canvas.height = height;
            const ctx2d = canvas.getContext('2d');
            if (ctx2d) {
                ctx2d.fillStyle = 'white';
                ctx2d.fillRect(0, 0, width, height);
                ctx2d.fillStyle = 'black';
                ctx2d.font = '24px monospace';
                for (let y = 40; y < height; y += 40) {
                    ctx2d.fillText(`line ${y / 40} of a shared document at ${width}x${height}`, 40, y);
                }
            }
            const clock = {x: width - 520, y: 0, width: 520, height: 60};
            const tick = () => {
                if (ctx2d) {
                    ctx2d.fillStyle = 'navy';
                    ctx2d.fillRect(clock.x, clock.y, clock.width, clock.height);
                    ctx2d.fillStyle = 'white';
                    ctx2d.font = '32px monospace';
                    ctx2d.fillText(new Date().toISOString(), clock.x + 16, clock.y + 42);
                }
            };
            tick();
            setInterval(tick, 1000 / 15);
            return canvas.captureStream(15);
        };
    }, size);
}
