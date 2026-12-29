// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import React from 'react';
import {useIntl} from 'react-intl';
import {STORAGE_CALLS_SHARE_AUDIO_WITH_SCREEN} from 'src/constants';

import OnOffSettingsSection from './on_off_settings_section';

export default function ScreenSharingSettingsSection() {
    const {formatMessage} = useIntl();

    return (
        <OnOffSettingsSection
            title={formatMessage({defaultMessage: 'Screen share audio'})}
            description={formatMessage({defaultMessage: 'Configure whether your screen shares include audio.'})}
            settingTitle={formatMessage({defaultMessage: 'Screen share audio'})}
            helpText={formatMessage({defaultMessage: 'Includes sound from your computer, or only from the tab when you share a browser tab. In the desktop app, also select Include screen share audio each time you share.'})}
            storageKey={STORAGE_CALLS_SHARE_AUDIO_WITH_SCREEN}
            defaultValue='on'
            inputName='enableAudioSharing'
        />
    );
}
