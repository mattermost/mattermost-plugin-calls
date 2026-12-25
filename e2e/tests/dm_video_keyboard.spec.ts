// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {expect, Locator, Page, test} from '@playwright/test';

import {apiSetEnableDMVideo} from '../config';
import {channelHeaderCallButton} from '../constants';
import PlaywrightDevPage from '../page';
import {acquireLockForTest, getUsernamesForTest, getUserStoragesForTest, newUserPageInBrowser, releaseLock} from '../utils';

const userStorages = getUserStoragesForTest();
const usernames = getUsernamesForTest();

test.describe('video calls in direct messages with the keyboard only', {tag: '@livekit'}, () => {
    test.use({storageState: userStorages[0]});

    let lockHeld = false;

    test.beforeEach(async () => {
        await acquireLockForTest('calls-config-lock', 200000);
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

    test('start, camera, self view, layout and leave', async ({page, browser}) => {
        const caller = new PlaywrightDevPage(page);
        const callee = await newUserPageInBrowser(browser, userStorages[1]);
        await callee.goto();
        await caller.gotoDM(usernames[1]);

        const joinButton = page.locator(channelHeaderCallButton);
        await tabTo(page, joinButton);
        await page.keyboard.press('Enter');
        await page.waitForFunction(() => window.callsClient && window.callsClient.isConnected && !window.callsClient.isDisconnected);
        await expect(page.locator('#calls-widget')).toBeVisible();
        await callee.answerIncomingCall();

        // Tab, not a shortcut: the plugin has no camera shortcut. The widget is last in the tab order,
        // so start where a keyboard user usually is, the message box, and Tab on to the widget.
        await page.locator('#post_textbox').focus();
        const widgetCamera = page.locator('#calls-widget-camera-toggle');
        await tabTo(page, widgetCamera);
        await page.keyboard.press('Space');
        await expect(widgetCamera).toHaveAttribute('aria-pressed', 'true');
        await caller.expectLocalCamera(true);
        await callee.expectRemoteCamera(true);

        await tabTo(page, page.locator('#calls-widget-expand-button'), 'backward');
        const [popoutPage] = await Promise.all([
            page.context().waitForEvent('page'),
            page.keyboard.press('Enter'),
        ]);
        const popout = new PlaywrightDevPage(popoutPage);
        await expect(popoutPage.getByTestId('calls-dm-video-stage')).toBeVisible();

        // Arrow keys move the floating self view between corners and announce where it went.
        const selfView = popoutPage.getByTestId('calls-self-view-tile');
        await tabTo(popoutPage, selfView);
        await expect(selfView).toHaveAttribute('data-corner', 'bottom-right');
        await popoutPage.keyboard.press('ArrowUp');
        await expect(selfView).toHaveAttribute('data-corner', 'top-right');
        await popoutPage.keyboard.press('ArrowLeft');
        await expect(selfView).toHaveAttribute('data-corner', 'top-left');
        await expect(selfView).toHaveAccessibleName(/^Self view, top left\./);
        await expect(popoutPage.getByRole('status').filter({hasText: 'Self view moved to top left'})).toBeAttached();

        // The menu opens on the checked view; arrows move through the views and Enter picks one.
        const viewButton = popoutPage.locator('#calls-view-button');
        const stage = popoutPage.getByTestId('calls-dm-video-stage');
        await tabTo(popoutPage, viewButton);
        await popoutPage.keyboard.press('Enter');
        await expect(popoutPage.getByRole('radio', {name: 'Speaker', exact: true})).toBeFocused();
        await popoutPage.keyboard.press('ArrowDown');
        await popoutPage.keyboard.press('ArrowDown');
        await expect(popoutPage.getByRole('radio', {name: 'Grid', exact: true})).toBeFocused();
        await popoutPage.keyboard.press('Enter');
        await expect(stage).toHaveAttribute('data-arrangement', 'grid');

        // Picking a view and Escape both close the menu without losing focus, and Escape keeps the view.
        await expect(viewButton).toBeFocused();
        await popoutPage.keyboard.press('Enter');
        await expect(popoutPage.getByRole('radiogroup')).toBeVisible();
        await popoutPage.keyboard.press('ArrowDown');
        await popoutPage.keyboard.press('Escape');
        await expect(popoutPage.getByRole('radiogroup')).toBeHidden();
        await expect(viewButton).toBeFocused();
        await expect(stage).toHaveAttribute('data-arrangement', 'grid');

        // Enter, not Space: the call window takes Space for push to talk even on a focused button.
        const popoutCamera = popoutPage.locator('#calls-popout-camera-toggle');
        await tabTo(popoutPage, popoutCamera);
        await popoutPage.keyboard.press('Enter');
        await expect(popoutCamera).toHaveAttribute('aria-pressed', 'false');
        await popout.expectLocalCamera(false);
        await callee.expectRemoteCamera(false);

        // The shortcut, because Tab can't reach the Leave button in the call window. The app picks the
        // modifier from navigator.platform, which the emulated device sets, so read it from the page.
        // Leaving closes the call window before the key is released, so a closed page is the expected outcome.
        const isMac = await popoutPage.evaluate(() => navigator.platform.toUpperCase().includes('MAC'));
        const popoutClosed = popoutPage.waitForEvent('close');
        await popoutPage.keyboard.press(isMac ? 'Meta+Shift+L' : 'Control+Shift+L').catch((err) => {
            if (!popoutPage.isClosed()) {
                throw err;
            }
        });
        await popoutClosed;
        await page.waitForFunction(() => !window.callsClient || window.callsClient.isDisconnected);
        await expect(page.locator('#calls-widget')).toBeHidden();
        await expect(callee.page.locator('#calls-widget')).toBeHidden();

        await callee.page.context().close();
    });
});

// Presses Tab (or Shift+Tab) until the target has focus, so the test also proves it is reachable in the tab order.
async function tabTo(page: Page, target: Locator, direction: 'forward' | 'backward' = 'forward', maxPresses = 80) {
    const key = direction === 'forward' ? 'Tab' : 'Shift+Tab';
    await expect(target).toBeVisible();
    for (let i = 0; i < maxPresses; i++) {
        // eslint-disable-next-line no-await-in-loop
        if (await target.evaluate((el) => el === document.activeElement)) {
            return;
        }
        // eslint-disable-next-line no-await-in-loop
        await page.keyboard.press(key);
    }
    await expect(target, `not reachable within ${maxPresses} presses of ${key}`).toBeFocused({timeout: 1000});
}
