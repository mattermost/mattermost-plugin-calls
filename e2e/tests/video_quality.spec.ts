// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {expect, Page, test} from '@playwright/test';

import {apiSetEnableDMVideo} from '../config';
import PlaywrightDevPage, {RemoteVideoSource} from '../page';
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

        // Share before the camera is on: a CI runner's sender has about 2.5 Mbps, and with a camera
        // as well Chrome drops the full-size simulcast layer for lack of bandwidth. That is the
        // sender's link, not the viewer, so it would hide what this test is for.
        await stubDisplayMedia(caller.page, shareSourceSize);
        await caller.page.locator('#share-screen').click();
        await expect(callee.page.locator('#screen-player')).toBeVisible();

        const calleePopout = await withVideoReport(caller, callee, 'screen_share', async () => {
            await callee.expectRemoteVideoQualityHigh('screen_share');
            await callee.expectRemoteVideoFrameSize('screen_share', shareSourceSize);
            await callee.expectVideoElementSize(callee.page.locator('#screen-player'), shareSourceSize);

            const popout = await callee.openPopout();
            await popout.expectRemoteVideoQualityHigh('screen_share');
            await popout.expectRemoteVideoFrameSize('screen_share', shareSourceSize);
            await popout.expectVideoElementSize(popout.page.locator('#screen-player'), shareSourceSize);
            return popout;
        });

        // With the camera on too, both views still ask for the full-size share (MM-69110), and the
        // camera keeps its own 720p.
        await caller.toggleCamera();
        await callee.expectRemoteVideoFrameSize('camera', camera720p);
        await callee.expectRemoteVideoQualityHigh('screen_share');
        await calleePopout.expectRemoteVideoQualityHigh('screen_share');

        await endDMCall(caller, callee);
    });
});

// Attaches what the sender encodes and what the viewer asks for and gets, so a failure says whether
// the viewer is stuck on a low layer (MM-69110) or the sender cut resolution, and why.
async function withVideoReport<T>(sender: PlaywrightDevPage, viewer: PlaywrightDevPage, source: RemoteVideoSource, check: () => Promise<T>): Promise<T> {
    try {
        return await check();
    } finally {
        await test.info().attach(`${source}-video.json`, {
            contentType: 'application/json',
            body: JSON.stringify({
                sender: await sender.describeLocalVideo(source),
                senderCamera: await sender.describeLocalVideo('camera'),
                receiver: await viewer.describeRemoteVideo(source),
            }, null, 2),
        });
    }
}

// Replaces the screen picker with a canvas of a known size that keeps changing, so the encoder
// keeps sending frames.
async function stubDisplayMedia(page: Page, size: {width: number, height: number}) {
    await page.evaluate(({width, height}) => {
        navigator.mediaDevices.getDisplayMedia = async () => {
            const canvas = document.createElement('canvas');
            canvas.width = width;
            canvas.height = height;
            const ctx2d = canvas.getContext('2d');
            const draw = () => {
                if (ctx2d) {
                    ctx2d.fillStyle = `hsl(${Date.now() % 360}, 60%, 50%)`;
                    ctx2d.fillRect(0, 0, width, height);
                    ctx2d.fillStyle = 'white';
                    ctx2d.font = '48px sans-serif';
                    ctx2d.fillText(new Date().toISOString(), 40, height / 2);
                }
                requestAnimationFrame(draw);
            };
            draw();
            return canvas.captureStream(30);
        };
    }, size);
}
