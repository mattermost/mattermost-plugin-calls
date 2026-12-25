// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {GlobalState} from '@mattermost/types/store';
import AudioDevicesSettingsSection from 'src/components/user_settings/audio_devices_settings_section';
import RaiseHandSettingsSection from 'src/components/user_settings/raise_hand_settings_section';
import ScreenSharingSettingsSection from 'src/components/user_settings/screen_sharing_settings_section';
import VideoDevicesSettingsSection from 'src/components/user_settings/video_devices_settings_section';
import {PluginRegistry} from 'src/types/mattermost-webapp';

import {pluginId} from './manifest';
import {registerCallsUserSettings, userSettingsSections} from './user_settings';

const stateWithConfig = (config: Record<string, boolean>) => ({
    [`plugins-${pluginId}`]: {callsConfig: {AllowScreenSharing: true, ...config}},
} as unknown as GlobalState);

const withVideo = [
    {title: 'calls-audio-devices', component: AudioDevicesSettingsSection},
    {title: 'calls-video-devices', component: VideoDevicesSettingsSection},
    {title: 'calls-screen-sharing', component: ScreenSharingSettingsSection},
    {title: 'calls-raise-hand', component: RaiseHandSettingsSection},
];

const withoutVideo = withVideo.filter((section) => section.component !== VideoDevicesSettingsSection);

describe('userSettingsSections', () => {
    test.each([
        ['both video settings are off', {EnableDMVideo: false, EnableMultiPartyVideo: false, MultiPartyVideoAllowed: true}, withoutVideo],
        ['direct message video is on', {EnableDMVideo: true, EnableMultiPartyVideo: false, MultiPartyVideoAllowed: false}, withVideo],
        ['multi-party video is on and licensed', {EnableDMVideo: false, EnableMultiPartyVideo: true, MultiPartyVideoAllowed: true}, withVideo],
        ['multi-party video is on but unlicensed', {EnableDMVideo: false, EnableMultiPartyVideo: true, MultiPartyVideoAllowed: false}, withoutVideo],
    ])('when %s', (_, config, expected) => {
        expect(userSettingsSections(stateWithConfig(config))).toEqual(expected);
    });
});

describe('userSettingsSections with screen sharing', () => {
    test('leaves out Screen sharing when the admin turned screen sharing off', () => {
        expect(userSettingsSections(stateWithConfig({EnableDMVideo: true, AllowScreenSharing: false}))).toEqual(
            withVideo.filter((section) => section.component !== ScreenSharingSettingsSection),
        );
    });
});

describe('registerCallsUserSettings', () => {
    test('registers the Calls tab with the sections for the current config', () => {
        const registry = {registerUserSettings: jest.fn()} as unknown as PluginRegistry;

        registerCallsUserSettings(registry, stateWithConfig({EnableDMVideo: true}));

        expect(registry.registerUserSettings).toHaveBeenCalledWith({
            id: pluginId,
            uiName: 'Calls',
            icon: 'icon-phone-in-talk',
            sections: withVideo,
        });
    });
});
