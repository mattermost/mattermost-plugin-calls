// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {GlobalState} from '@mattermost/types/store';
import {ComponentType} from 'react';
import AudioDevicesSettingsSection from 'src/components/user_settings/audio_devices_settings_section';
import RaiseHandSettingsSection from 'src/components/user_settings/raise_hand_settings_section';
import ScreenSharingSettingsSection from 'src/components/user_settings/screen_sharing_settings_section';
import VideoDevicesSettingsSection from 'src/components/user_settings/video_devices_settings_section';
import {allowScreenSharing, isAnyVideoCallsEnabled} from 'src/selectors';
import {PluginRegistry} from 'src/types/mattermost-webapp';

import {pluginId} from './manifest';

// Each component renders its own translated title. Core uses `title` only as the section's key.
type UserSettingsSection = {title: string; component: ComponentType};

export function userSettingsSections(state: GlobalState): UserSettingsSection[] {
    const sections: UserSettingsSection[] = [
        {title: 'calls-audio-devices', component: AudioDevicesSettingsSection},
    ];

    if (isAnyVideoCallsEnabled(state)) {
        sections.push({title: 'calls-video-devices', component: VideoDevicesSettingsSection});
    }

    if (allowScreenSharing(state)) {
        sections.push({title: 'calls-screen-sharing', component: ScreenSharingSettingsSection});
    }

    sections.push({title: 'calls-raise-hand', component: RaiseHandSettingsSection});

    return sections;
}

// Registering again replaces the Calls tab, so call this whenever the config may have changed.
export function registerCallsUserSettings(registry: PluginRegistry, state: GlobalState) {
    registry.registerUserSettings({
        id: pluginId,
        uiName: 'Calls',
        icon: 'icon-phone-in-talk',
        sections: userSettingsSections(state),
    });
}
