// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {expect, test} from '@playwright/test';

import PlaywrightDevPage from '../page';
import {getUserStoragesForTest, startCallAndPopoutFromPage} from '../utils';

const userStorages = getUserStoragesForTest();

test.beforeEach(async ({page}) => {
    const devPage = new PlaywrightDevPage(page);
    await devPage.goto();
});

test.afterEach(async ({page}) => {
    const devPage = new PlaywrightDevPage(page);
    await devPage.slashCallEnd();
});

test.describe('popout chat drawer', {tag: '@livekit'}, () => {
    test.use({storageState: userStorages[0]});

    test('opens and closes from the chat button', async ({page}) => {
        const [, popOut] = await startCallAndPopoutFromPage(new PlaywrightDevPage(page));
        await expect(popOut.page.locator('#calls-expanded-view')).toBeVisible();

        const chatButton = popOut.page.locator('#calls-popout-chat-button');
        const drawer = popOut.page.locator('#sidebar-right');

        await chatButton.click();
        await expect(drawer.getByTestId('call-thread')).toBeVisible();

        await chatButton.click();
        await expect(drawer).toBeHidden();

        await chatButton.click();
        await expect(drawer.getByTestId('call-thread')).toBeVisible();

        await chatButton.click();
        await expect(drawer).toBeHidden();
    });
});
