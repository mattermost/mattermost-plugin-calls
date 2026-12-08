// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

// MM-68570: popout/expanded view is deferred on the LiveKit v2 branch until
// the popout feature ships. Every test in this file is test.skip'd; revisit
// when the popout window starts working.

import {expect, test} from '@playwright/test';

import PlaywrightDevPage from '../page';
import {getChannelNamesForTest, getUsernamesForTest, getUserStoragesForTest, startCallAndPopoutFromPage} from '../utils';

const userStorages = getUserStoragesForTest();

test.beforeEach(async ({page}) => {
    const devPage = new PlaywrightDevPage(page);
    await devPage.goto();
});

test.describe('popout window', {tag: '@livekit'}, () => {
    test.use({storageState: userStorages[0]});

    test.skip('popout opens muted', async ({page}) => {
        const [_, popOut] = await startCallAndPopoutFromPage(new PlaywrightDevPage(page));
        await expect(popOut.page.locator('#calls-expanded-view')).toBeVisible();

        // We update the text content to make the snapshot matching consistent since usernames will vary depending on test parallelism.
        const textEl = popOut.page.getByText(`${getUsernamesForTest()[0]} (you)`, {exact: true});
        await expect(textEl).toBeVisible();
        await textEl.evaluate((el, username) => {
            if (el.textContent) {
                el.textContent = el.textContent.replace(username, 'testuser');
            }
        }, getUsernamesForTest()[0]);

        expect(await popOut.page.locator('#calls-expanded-view-participants-grid').screenshot()).toMatchSnapshot('expanded-view-participants-grid.png');
        expect(await popOut.page.locator('#calls-expanded-view-controls').screenshot()).toMatchSnapshot('expanded-view-controls.png');
        await expect(popOut.page.locator('#calls-popout-mute-button')).toBeVisible();
        await expect(popOut.page.getByTestId('calls-popout-muted')).toBeVisible();
        await popOut.leaveFromPopout();
        await expect(page.locator('#calls-widget')).toBeHidden();
    });

    test.skip('popout opens in a DM channel', async ({page}) => {
        const [_, popOut] = await startCallAndPopoutFromPage(new PlaywrightDevPage(page));
        await expect(popOut.page.locator('#calls-expanded-view')).toBeVisible();
        await popOut.leaveFromPopout();
        await expect(page.locator('#calls-widget')).toBeHidden();
    });

    test.skip('window title matches', async ({page}) => {
        const [_, popOut] = await startCallAndPopoutFromPage(new PlaywrightDevPage(page));
        await expect(popOut.page.locator('#calls-expanded-view')).toBeVisible();
        await expect(popOut.page).toHaveTitle(`Call - ${getChannelNamesForTest()[0]}`);
        await expect(page).not.toHaveTitle(`Call - ${getChannelNamesForTest()[0]}`);
        await popOut.leaveFromPopout();
        await expect(page.locator('#calls-widget')).toBeHidden();
    });

    test.skip('supports chat', async ({page}) => {
        const [_, popOut] = await startCallAndPopoutFromPage(new PlaywrightDevPage(page));
        await expect(popOut.page.locator('#calls-expanded-view')).toBeVisible();

        await popOut.page.click('#calls-popout-chat-button');

        await expect(popOut.page.locator('#sidebar-right [data-testid=call-thread]')).toBeVisible();

        const replyTextbox = popOut.page.locator('#reply_textbox');
        const msg = 'Hello World, first call thread reply';
        await replyTextbox.type(msg);
        await replyTextbox.press('Enter');
        await expect(popOut.page.locator(`p:has-text("${msg}")`)).toBeVisible();

        await popOut.page.click('#calls-popout-chat-button');
        await expect(popOut.page.locator('#sidebar-right')).not.toBeVisible();

        await popOut.leaveFromPopout();
        await expect(page.locator('#calls-widget')).toBeHidden();
    });

    test.skip('supports chat in a DM channel', async ({page}) => {
        const [_, popOut] = await startCallAndPopoutFromPage(new PlaywrightDevPage(page));
        await expect(popOut.page.locator('#calls-expanded-view')).toBeVisible();

        await popOut.page.click('#calls-popout-chat-button');

        await expect(popOut.page.locator('#sidebar-right [data-testid=call-thread]')).toBeVisible();

        const replyTextbox = popOut.page.locator('#reply_textbox');
        const msg = 'Hello World, first call thread reply';
        await replyTextbox.type(msg);
        await replyTextbox.press('Enter');
        await expect(popOut.page.locator(`p:has-text("${msg}")`)).toBeVisible();

        await popOut.page.click('#calls-popout-chat-button');
        await expect(popOut.page.locator('#sidebar-right')).not.toBeVisible();

        await popOut.leaveFromPopout();
        await expect(page.locator('#calls-widget')).toBeHidden();
    });

    test.skip('expanding chat', async ({page}) => {
        const [_, popOut] = await startCallAndPopoutFromPage(new PlaywrightDevPage(page));
        await expect(popOut.page.locator('#calls-expanded-view')).toBeVisible();

        // Open chat thread
        await popOut.page.click('#calls-popout-chat-button');
        await expect(popOut.page.locator('#sidebar-right [data-testid=call-thread]')).toBeVisible();

        // Expand call thread
        await popOut.page.locator('[aria-label="Expand Sidebar Icon"]').click();

        // Verify leave button can be clicked. Checking for visibility would work even
        // if there's an element showing on top
        await popOut.page.locator('#calls-popout-leave-button').click();

        await expect(page.locator('#calls-widget')).toBeHidden();
    });

    test.skip('recording banner dismissed works cross-window and is remembered - clicked on widget', async ({
        page,
        context,
    }) => {
        const devPage = new PlaywrightDevPage(page);
        await devPage.goto();
        await devPage.startCall();

        const [popOut] = await Promise.all([
            context.waitForEvent('page'),
            page.click('#calls-widget-expand-button'),
        ]);
        await expect(popOut.locator('#calls-expanded-view')).toBeVisible();

        // start recording
        await popOut.locator('#calls-popout-settings-button').click();
        await expect(popOut.locator('#calls-popout-record-button')).toBeVisible();
        await popOut.locator('#calls-popout-record-button').click();

        // verify recording banner renders correctly on widget
        await expect(page.getByTestId('calls-widget-banner-recording')).toBeVisible();
        await expect(page.getByTestId('calls-widget-banner-recording')).toContainText('You\'re recording');

        // verify recording banner renders correctly in popout
        await expect(popOut.getByTestId('banner-recording')).toBeVisible();
        await expect(popOut.getByTestId('banner-recording')).toContainText('You\'re recording');

        // close prompt on widget
        await page.getByTestId('calls-widget-banner-close').click();
        await expect(page.getByTestId('calls-widget-banner-recording')).toBeHidden();

        // should close prompt on popout as well
        await expect(popOut.getByTestId('banner-recording')).toBeHidden();

        // close and reopen popout
        await popOut.close();
        await expect(popOut.isClosed()).toBeTruthy();
        const [popOut2] = await Promise.all([
            context.waitForEvent('page'),
            page.click('#calls-widget-expand-button'),
        ]);
        await expect(popOut2.locator('#calls-expanded-view')).toBeVisible();

        await expect(popOut2.getByTestId('banner-recording')).toBeHidden();

        // stop recording
        await popOut2.locator('#calls-popout-settings-button').click();
        await popOut2.locator('#calls-popout-record-button').click();

        // stop recording confirmation
        await expect(popOut2.locator('#stop_recording_confirmation')).toBeVisible();
        await popOut2.getByTestId('modal-confirm-button').click();

        // verify recording ended prompt renders correctly on widget and in popout
        await expect(popOut2.getByTestId('banner-recording-stopped')).toBeVisible();
        await expect(popOut2.getByTestId('banner-recording-stopped')).toContainText('Recording has stopped. Processing…');
        await expect(page.getByTestId('calls-widget-banner-recording')).toBeVisible();
        await expect(page.getByTestId('calls-widget-banner-recording')).toContainText('Recording has stopped. Processing…');

        // close prompt on widget
        await page.getByTestId('calls-widget-banner-close').click();
        await expect(page.getByTestId('calls-widget-banner-recording')).toBeHidden();

        // should close prompt on popout as well
        await expect(popOut2.getByTestId('banner-recording-stopped')).toBeHidden();

        // leave call
        await devPage.leaveFromWidget();
        await expect(page.locator('#calls-widget')).toBeHidden();
    });

    test.skip('recording banner dismissed works cross-window and is remembered - clicked on popout', async ({
        page,
        context,
    }) => {
        const devPage = new PlaywrightDevPage(page);
        await devPage.goto();
        await devPage.startCall();

        const [popOut] = await Promise.all([
            context.waitForEvent('page'),
            page.click('#calls-widget-expand-button'),
        ]);
        await expect(popOut.locator('#calls-expanded-view')).toBeVisible();

        // start recording
        await popOut.locator('#calls-popout-settings-button').click();
        await expect(popOut.locator('#calls-popout-record-button')).toBeVisible();
        await popOut.locator('#calls-popout-record-button').click();

        // verify recording banner renders correctly on widget
        await expect(page.getByTestId('calls-widget-banner-recording')).toBeVisible();
        await expect(page.getByTestId('calls-widget-banner-recording')).toContainText('You\'re recording');

        // verify recording banner renders correctly in popout
        await expect(popOut.getByTestId('banner-recording')).toBeVisible();
        await expect(popOut.getByTestId('banner-recording')).toContainText('You\'re recording');

        // close prompt on popout
        await popOut.getByTestId('popout-prompt-close').click();
        await expect(popOut.getByTestId('banner-recording')).toBeHidden();

        // should close prompt on widget as well
        await expect(page.getByTestId('calls-widget-banner-recording')).toBeHidden();

        // close and reopen popout
        await popOut.close();
        await expect(popOut.isClosed()).toBeTruthy();
        const [popOut2] = await Promise.all([
            context.waitForEvent('page'),
            page.click('#calls-widget-expand-button'),
        ]);
        await expect(popOut2.locator('#calls-expanded-view')).toBeVisible();

        await expect(popOut2.getByTestId('banner-recording')).toBeHidden();

        // stop recording
        await popOut2.locator('#calls-popout-settings-button').click();
        await popOut2.locator('#calls-popout-record-button').click();

        // stop recording confirmation
        await expect(popOut2.locator('#stop_recording_confirmation')).toBeVisible();
        await popOut2.getByTestId('modal-confirm-button').click();

        // verify recording ended prompt renders correctly on widget and in popout
        await expect(page.getByTestId('calls-widget-banner-recording')).toBeVisible();
        await expect(page.getByTestId('calls-widget-banner-recording')).toContainText('Recording has stopped. Processing…');
        await expect(popOut2.getByTestId('banner-recording-stopped')).toBeVisible();
        await expect(popOut2.getByTestId('banner-recording-stopped')).toContainText('Recording has stopped. Processing…');

        // close prompt on popout
        await popOut2.getByTestId('popout-prompt-close').click();
        await expect(popOut2.getByTestId('banner-recording-stopped')).toBeHidden();

        // should close prompt on widget as well
        await expect(page.getByTestId('calls-widget-banner-recording')).toBeHidden();

        // leave call
        await devPage.leaveFromWidget();
        await expect(page.locator('#calls-widget')).toBeHidden();
    });

    test.skip('/call leave slash command', async ({page, context}) => {
        const devPage = new PlaywrightDevPage(page);
        await devPage.goto();
        await devPage.startCall();

        const [popOut, _] = await Promise.all([
            context.waitForEvent('page'),
            page.click('#calls-widget-expand-button'),
        ]);
        await expect(popOut.locator('#calls-expanded-view')).toBeVisible();

        await popOut.click('#calls-popout-chat-button');

        await expect(popOut.locator('#sidebar-right [data-testid=call-thread]')).toBeVisible();

        await popOut.locator('#reply_textbox').fill('/call leave ');
        await popOut.getByTestId('SendMessageButton').click();

        // Verify we left the call.
        await expect(page.locator('#calls-widget')).toBeHidden();
        await expect(popOut.isClosed()).toEqual(true);
    });

    test.skip('webapp ws reconnect', async ({page, context}) => {
        const devPage = new PlaywrightDevPage(page);
        await devPage.goto();
        await devPage.startCall();

        const [popOut, _] = await Promise.all([
            context.waitForEvent('page'),
            page.click('#calls-widget-expand-button'),
        ]);
        await expect(popOut.locator('#calls-expanded-view')).toBeVisible();

        // Trigger ws disconnect.
        await popOut.evaluate(() => {
            const wsClient = window.plugins['com.mattermost.calls'].wsClient;
            wsClient.conn.close();
        });

        // Wait a few seconds to let the reconnect handler run.
        await devPage.wait(5000);

        // Make sure participants are visibile.
        await expect(popOut.locator('#calls-expanded-view')).toBeVisible();

        // We update the text content to make the snapshot matching consistent since usernames will vary depending on test parallelism.
        const textEl = popOut.getByText(`${getUsernamesForTest()[0]} (you)`, {exact: true});
        await expect(textEl).toBeVisible();
        await textEl.evaluate((el, username) => {
            if (el.textContent) {
                el.textContent = el.textContent.replace(username, 'testuser');
            }
        }, getUsernamesForTest()[0]);

        expect(await popOut.locator('#calls-expanded-view-participants-grid').screenshot()).toMatchSnapshot('expanded-view-participants-grid.png');

        // leave call
        await devPage.leaveFromWidget();
        await expect(page.locator('#calls-widget')).toBeHidden();
    });
});

test.describe('popout window - reactions', {tag: '@livekit'}, () => {
    test.use({storageState: userStorages[0]});

    test.skip('raising hand', async ({page, context}) => {
        const devPage = new PlaywrightDevPage(page);
        await devPage.startCall();

        const [popOut, _] = await Promise.all([
            context.waitForEvent('page'),
            page.click('#calls-widget-expand-button'),
        ]);
        await expect(popOut.locator('#calls-popout-emoji-picker-button')).toBeVisible();

        await popOut.locator('#calls-popout-emoji-picker-button').click();

        await expect(popOut.getByTestId('raise-hand-button')).toBeVisible();
        await popOut.getByTestId('raise-hand-button').click();
        await expect(popOut.getByTestId('lower-hand-button')).toBeVisible();
        await popOut.getByTestId('lower-hand-button').click();
        await expect(popOut.getByTestId('raise-hand-button')).toBeVisible();

        await devPage.leaveCall();
    });

    test.skip('quick reaction', async ({page, context}) => {
        const devPage = new PlaywrightDevPage(page);
        await devPage.startCall();

        const [popOut, _] = await Promise.all([
            context.waitForEvent('page'),
            page.click('#calls-widget-expand-button'),
        ]);
        await expect(popOut.locator('#calls-popout-emoji-picker-button')).toBeVisible();

        // Open reaction bar
        await popOut.locator('#calls-popout-emoji-picker-button').click();

        // Verify the reactions bar is visibile and the full reaction picker is not
        await expect(popOut.locator('#calls-popout-emoji-bar')).toBeVisible();
        await expect(popOut.locator('#calls-popout-emoji-picker')).toBeHidden();

        // Quick react
        await popOut.locator('span.emoticon').first().click();

        // Verify that reacting closes the bar
        await expect(popOut.locator('#calls-popout-emoji-bar')).toBeHidden();
        await expect(popOut.locator('#calls-popout-emoji-picker')).toBeHidden();

        // Open reaction bar
        await popOut.locator('#calls-popout-emoji-picker-button').click();

        // Verify the reactions bar is visibile and the full reaction picker is not
        await expect(popOut.locator('#calls-popout-emoji-bar')).toBeVisible();
        await expect(popOut.locator('#calls-popout-emoji-picker')).toBeHidden();

        // Press Escape
        await popOut.keyboard.press('Escape');

        // Verify that hitting Escape key closes it
        await expect(popOut.locator('#calls-popout-emoji-bar')).toBeHidden();
        await expect(popOut.locator('#calls-popout-emoji-picker')).toBeHidden();

        // Open reaction bar
        await popOut.locator('#calls-popout-emoji-picker-button').click();

        // Verify the reactions bar is visibile and the full reaction picker is not
        await expect(popOut.locator('#calls-popout-emoji-bar')).toBeVisible();
        await expect(popOut.locator('#calls-popout-emoji-picker')).toBeHidden();

        // Click outside
        await popOut.locator('#calls-expanded-view').click({force: true, position: {x: 0, y: 0}});

        // Verify that clicking outside closes it
        await expect(popOut.locator('#calls-popout-emoji-bar')).toBeHidden();
        await expect(popOut.locator('#calls-popout-emoji-picker')).toBeHidden();

        await devPage.leaveCall();
    });

    test.skip('reaction picker', async ({page, context}) => {
        const devPage = new PlaywrightDevPage(page);
        await devPage.startCall();

        const [popOut, _] = await Promise.all([
            context.waitForEvent('page'),
            page.click('#calls-widget-expand-button'),
        ]);
        await expect(popOut.locator('#calls-popout-emoji-picker-button')).toBeVisible();

        // Open reaction bar
        await popOut.locator('#calls-popout-emoji-picker-button').click();
        await expect(popOut.locator('#calls-popout-emoji-bar')).toBeVisible();

        // Open reaction picker
        await popOut.locator('i.icon-emoticon-plus-outline').click();
        await expect(popOut.locator('#calls-popout-emoji-picker')).toBeVisible();

        // Pick a reaction
        await popOut.locator('button.epr-visible').first().click();

        // Verify that reacting closes both the bar and picker
        await expect(popOut.locator('#calls-popout-emoji-bar')).toBeHidden();
        await expect(popOut.locator('#calls-popout-emoji-picker')).toBeHidden();

        // Open reaction bar
        await popOut.locator('#calls-popout-emoji-picker-button').click();
        await expect(popOut.locator('#calls-popout-emoji-bar')).toBeVisible();

        // Open reaction picker
        await popOut.locator('i.icon-emoticon-plus-outline').click();
        await expect(popOut.locator('#calls-popout-emoji-picker')).toBeVisible();

        // Press Escape
        await popOut.keyboard.press('Escape');

        // Verify that hitting Escape key closes everything
        await expect(popOut.locator('#calls-popout-emoji-bar')).toBeHidden();
        await expect(popOut.locator('#calls-popout-emoji-picker')).toBeHidden();

        // Open reaction bar
        await popOut.locator('#calls-popout-emoji-picker-button').click();
        await expect(popOut.locator('#calls-popout-emoji-bar')).toBeVisible();

        // Open reaction picker
        await popOut.locator('i.icon-emoticon-plus-outline').click();
        await expect(popOut.locator('#calls-popout-emoji-picker')).toBeVisible();

        // Click outside
        await popOut.locator('#calls-expanded-view').click({force: true, position: {x: 0, y: 0}});

        // Verify that clicking outside closes everything
        await expect(popOut.locator('#calls-popout-emoji-bar')).toBeHidden();
        await expect(popOut.locator('#calls-popout-emoji-picker')).toBeHidden();

        await devPage.leaveCall();
    });
});

test.describe('popout window - screen sharing', {tag: '@livekit'}, () => {
    test.use({storageState: userStorages[0]});

    test.skip('player renders correctly', async ({page, context}) => {
        const devPage = new PlaywrightDevPage(page);
        await devPage.startCall();

        const [popOut] = await Promise.all([
            context.waitForEvent('page'),
            page.click('#calls-widget-expand-button'),
        ]);

        await expect(popOut.locator('#calls-expanded-view')).toBeVisible();

        // Verify screen player is hidden
        await expect(popOut.locator('#screen-player')).toBeHidden();

        // Start screen sharing
        await popOut.locator('#calls-popout-screenshare-button').click();

        // Verify screen player is visible
        await expect(popOut.locator('#screen-player')).toBeVisible();

        // Verify the player is actually showing something
        const box = await popOut.locator('#screen-player').boundingBox();
        expect(box?.width).toBeGreaterThan(1000);
        expect(box?.height).toBeGreaterThan(500);

        // Stop screen sharing
        await popOut.locator('#calls-popout-screenshare-button').click();

        // Verify screen player is now hidden
        await expect(popOut.locator('#screen-player')).toBeHidden();

        // Leave call
        await devPage.leaveCall();
    });
});
