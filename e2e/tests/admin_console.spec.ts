// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

// MM-68570: admin_console tests stay `test.fixme` until the LiveKit-specific
// snapshot PNGs (calls-livekit-service-section, livekit-url-*,
// livekit-api-secret-*) are generated against the docker-compose stack from
// MM-68789. Snapshot regeneration is a follow-up to this PR — see plan
// /Users/billg/.claude/plans/iterative-napping-pike.md.

import {expect, test} from '@playwright/test';

import {apiSetEnableLiveCaptions, apiSetEnableTranscriptions} from '../config';
import {adminState, baseURL} from '../constants';
import {acquireLock, releaseLock, resizeAndScreenshot, wait} from '../utils';

test.describe('admin console', {tag: '@livekit'}, () => {
    test.use({storageState: adminState.storageStatePath});

    test.beforeEach(async () => {
        if (test.info().title === 'config sections') {
            test.setTimeout(200000);

            // We acquire a file system lock so that we don't cause a conflict with other
            // tests that update the config.
            await acquireLock('calls-config-lock');
        }
    });

    test.afterEach(() => {
        if (test.info().title === 'config sections') {
            releaseLock('calls-config-lock');
        }
    });

    test.fixme('config sections', async ({page}) => {
        await apiSetEnableTranscriptions(true);
        await apiSetEnableLiveCaptions(true);

        // Go to the plugin settings page.
        await page.goto(`${baseURL}/admin_console/plugins/plugin_com.mattermost.calls_v2`);

        // Verify page header is present.
        await expect(page.locator('.admin-console__header')).toContainText('Calls');

        // Verify all sections render as expected.
        await expect(await resizeAndScreenshot(page, 'calls-general-settings-section')).toMatchSnapshot('calls-system-console-general-settings-section.png', {maxDiffPixels: 0});
        await expect(await resizeAndScreenshot(page, 'calls-livekit-service-section')).toMatchSnapshot('calls-system-console-livekit-service-section.png', {maxDiffPixels: 0});
        await expect(await resizeAndScreenshot(page, 'calls-recordings-section')).toMatchSnapshot('calls-system-console-recordings-section.png', {maxDiffPixels: 0});
        await expect(await resizeAndScreenshot(page, 'calls-transcriptions-section')).toMatchSnapshot('calls-system-console-transcriptions-section.png', {maxDiffPixels: 0});
        await expect(await resizeAndScreenshot(page, 'calls-live-captions-section')).toMatchSnapshot('calls-system-console-live-captions-section.png', {maxDiffPixels: 0});
    });

    test.fixme('config settings', async ({page}) => {
        // Go to the plugin settings page.
        await page.goto(`${baseURL}/admin_console/plugins/plugin_com.mattermost.calls_v2`);

        // Check radio input
        await page.getByTestId('PluginSettings.PluginStates.com+mattermost+calls_v2.Enablefalse').click();

        // wait for any animation to complete
        await wait(1000);
        await expect(await resizeAndScreenshot(page, 'PluginSettings.PluginStates.com+mattermost+calls_v2.Enable')).toMatchSnapshot('calls-system-console-enable-plugin-false.png', {maxDiffPixels: 0});

        await page.getByTestId('PluginSettings.PluginStates.com+mattermost+calls_v2.Enabletrue').click();

        // wait for any animation to complete
        await wait(1000);
        await expect(await resizeAndScreenshot(page, 'PluginSettings.PluginStates.com+mattermost+calls_v2.Enable')).toMatchSnapshot('calls-system-console-enable-plugin-true.png', {maxDiffPixels: 0});

        // Check number input
        await expect(await resizeAndScreenshot(page, 'PluginSettings.Plugins.com+mattermost+calls_v2.maxcallparticipants')).toMatchSnapshot('calls-system-console-max-call-participants-default.png', {maxDiffPixels: 0});
        await page.getByTestId('PluginSettings.Plugins.com+mattermost+calls_v2.maxcallparticipantsnumber').fill('10');
        await expect(await resizeAndScreenshot(page, 'PluginSettings.Plugins.com+mattermost+calls_v2.maxcallparticipants')).toMatchSnapshot('calls-system-console-max-call-participants-modified.png', {maxDiffPixels: 0});

        // Check text input
        await page.getByTestId('PluginSettings.Plugins.com+mattermost+calls_v2.livekiturlinput').fill('wss://livekit.local:7880');
        await expect(await resizeAndScreenshot(page, 'PluginSettings.Plugins.com+mattermost+calls_v2.livekiturl')).toMatchSnapshot('calls-system-console-livekit-url-filled.png', {maxDiffPixels: 0});
        await page.getByTestId('PluginSettings.Plugins.com+mattermost+calls_v2.livekiturlinput').clear();
        await expect(await resizeAndScreenshot(page, 'PluginSettings.Plugins.com+mattermost+calls_v2.livekiturl')).toMatchSnapshot('calls-system-console-livekit-url-empty.png', {maxDiffPixels: 0});

        // Check dropdown input
        await page.getByTestId('PluginSettings.Plugins.com+mattermost+calls_v2.recordingqualitydropdown').selectOption('High');
        await expect(await resizeAndScreenshot(page, 'PluginSettings.Plugins.com+mattermost+calls_v2.recordingquality')).toMatchSnapshot('calls-system-console-recording-quality.png', {maxDiffPixels: 0});

        // Ensure AllowScreenSharing defaults to true
        await expect(page.getByTestId('PluginSettings.Plugins.com+mattermost+calls_v2.allowscreensharingtrue')).toBeChecked();
        await expect(page.getByTestId('PluginSettings.Plugins.com+mattermost+calls_v2.allowscreensharingfalse')).not.toBeChecked();

        // Check LiveKitAPISecret secret setting
        await expect(await resizeAndScreenshot(page, 'PluginSettings.Plugins.com+mattermost+calls_v2.livekitapisecret')).toMatchSnapshot('calls-system-console-livekit-api-secret-empty.png', {maxDiffPixels: 0});
        await page.getByTestId('PluginSettings.Plugins.com+mattermost+calls_v2.livekitapisecretinput').fill('secret');
        await expect(await resizeAndScreenshot(page, 'PluginSettings.Plugins.com+mattermost+calls_v2.livekitapisecret')).toMatchSnapshot('calls-system-console-livekit-api-secret-filled.png', {maxDiffPixels: 0});
    });
});
