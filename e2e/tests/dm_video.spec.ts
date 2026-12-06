// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {expect, Page, test} from '@playwright/test';

import {apiSetEnableDMVideo} from '../config';
import PlaywrightDevPage from '../page';
import {
    acquireLock,
    endDMCall,
    getUsernamesForTest,
    getUserStoragesForTest,
    newUserPageInBrowser,
    releaseLock,
    startDMCall,
    wait,
} from '../utils';

const userStorages = getUserStoragesForTest();
const usernames = getUsernamesForTest();

// livekit.TrackSource_CAMERA in the token's canPublishSources.
const cameraTrackSource = 1;

test.describe('video calls in direct messages', {tag: '@livekit'}, () => {
    test.use({storageState: userStorages[0]});

    // EnableDMVideo is server-wide, so every test here holds the config lock and pages load only after it is set.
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

    test('camera on while ringing, then answered', async ({page, browser}) => {
        const caller = new PlaywrightDevPage(page);
        const callee = await newUserPageInBrowser(browser, userStorages[1]);
        await callee.goto();
        await caller.gotoDM(usernames[1]);

        await caller.startCall();
        await caller.toggleCamera();

        // While ringing only the caller's own camera shows, as the large self view.
        const selfPreview = caller.widgetVideoTileOf(usernames[0], true);
        await expect(selfPreview).toHaveAttribute('data-state', 'video');
        await expect(callee.page.getByTestId('call-incoming')).toBeVisible();
        await expect(callee.page.getByTestId('video-tile')).toHaveCount(0);

        await callee.answerIncomingCall();
        await callee.expectRemoteCamera(true);
        await expect(callee.widgetVideoTileOf(usernames[0])).toHaveAttribute('data-state', 'video');

        await endDMCall(caller, callee);
    });

    test('camera on and off during the call', async ({page, browser}) => {
        const {caller, callee} = await startDMCall(page, browser);

        await caller.toggleCamera();
        await callee.expectRemoteCamera(true);
        await expect(callee.widgetVideoTileOf(usernames[0])).toHaveAttribute('data-state', 'video');

        await caller.toggleCamera();
        await callee.expectRemoteCamera(false);
        await expect(callee.page.locator('[data-testid="video-tile"][data-state="video"]')).toHaveCount(0);

        // The expanded call window has its own camera control on the same connection.
        const callerPopout = await caller.openPopout();
        await callerPopout.toggleCamera('popout');
        await callee.expectRemoteCamera(true);
        await expect(caller.page.locator('#calls-widget-camera-toggle')).toHaveAttribute('aria-pressed', 'true');

        await callerPopout.toggleCamera('popout');
        await callee.expectRemoteCamera(false);

        await endDMCall(caller, callee);
    });

    test('view layouts', async ({page, browser}) => {
        const {caller, callee} = await startDMCall(page, browser);
        await Promise.all([caller.toggleCamera(), callee.toggleCamera()]);

        const popout = await caller.openPopout();
        const stage = popout.page.getByTestId('calls-dm-video-stage');
        await expect(stage).toHaveAttribute('data-arrangement', 'pip');

        const layouts = [
            {name: 'Grid', arrangement: 'grid'},
            {name: 'Speaker with side strip', arrangement: 'side'},
            {name: 'Speaker', arrangement: 'pip'},
        ];
        for (const layout of layouts) {
            /* eslint-disable no-await-in-loop */
            await popout.page.locator('#calls-view-button').click();
            await popout.page.getByRole('radio', {name: layout.name, exact: true}).click();
            await expect(stage).toHaveAttribute('data-arrangement', layout.arrangement);

            await popout.page.locator('#calls-view-button').click();
            await expect(popout.page.getByRole('radio', {name: layout.name, exact: true})).toHaveAttribute('aria-checked', 'true');
            await popout.page.keyboard.press('Escape');
            await expect(popout.page.getByRole('radiogroup')).toBeHidden();
            /* eslint-enable no-await-in-loop */
        }

        // Both cameras stay live through every layout change.
        await expect(popout.page.getByTestId('calls-stage-other-slot').getByTestId('video-tile')).toHaveAttribute('data-state', 'video');

        await endDMCall(caller, callee);
    });

    test('setting off: no camera controls and the server refuses a camera publish', async ({page, browser}) => {
        await apiSetEnableDMVideo(false);
        const {caller, callee} = await startDMCall(page, browser);

        await expect(caller.page.locator('#calls-widget-camera-toggle')).toHaveCount(0);
        await expect(callee.page.locator('#calls-widget-camera-toggle')).toHaveCount(0);
        const callerPopout = await caller.openPopout();
        await expect(callerPopout.page.locator('#calls-popout-leave-button')).toBeVisible();
        await expect(callerPopout.page.locator('#calls-popout-camera-toggle')).toHaveCount(0);
        await expect(callerPopout.page.locator('#calls-view-button')).toHaveCount(0);
        await callerPopout.page.close();

        const attempt = await publishCameraBypassingClientCheck(caller.page);
        expect(attempt.grantedSources).not.toContain(cameraTrackSource);
        expect(attempt.published, 'the server accepted a camera publish its token never granted').toBe(false);

        // Give a publish the server wrongly accepted time to reach the other side.
        await wait(5000);
        const calleeSeesCamera = await callee.page.evaluate(() => {
            const participants = Array.from(window.callsClient.room.remoteParticipants.values()) as any[];
            return participants.some((p) => Boolean(p.getTrackPublication('camera')));
        });
        expect(calleeSeesCamera).toBe(false);

        await endDMCall(caller, callee);
    });

    test('channel calls have no camera even with the setting on', async ({page}) => {
        const devPage = new PlaywrightDevPage(page);
        await devPage.goto();
        await devPage.startCall();

        await expect(page.locator('#calls-widget-camera-toggle')).toHaveCount(0);
        const grantedSources = await page.evaluate(() => Array.from(window.callsClient.room.localParticipant.permissions?.canPublishSources ?? []));
        expect(grantedSources).not.toContain(cameraTrackSource);

        await devPage.leaveCall();
    });
});

// The client refuses a camera publish the token doesn't allow, so clearing its copy of the
// grant is the only way to check the server refuses it too.
async function publishCameraBypassingClientCheck(page: Page) {
    return page.evaluate(async () => {
        const participant = window.callsClient.room.localParticipant;
        const grantedSources = Array.from(participant.permissions?.canPublishSources ?? []) as number[];
        participant.permissions.canPublishSources = [];

        const stream = await navigator.mediaDevices.getUserMedia({video: true});
        const [track] = stream.getVideoTracks();
        const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('publish did not settle within 10s')), 10000));
        try {
            await Promise.race([participant.publishTrack(track, {source: 'camera'}), timeout]);
            return {grantedSources, published: true, error: ''};
        } catch (err) {
            return {grantedSources, published: false, error: String(err)};
        } finally {
            track.stop();
        }
    });
}
