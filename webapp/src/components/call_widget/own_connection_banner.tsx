// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import React from 'react';
import {useIntl} from 'react-intl';
import WidgetBanner from 'src/components/call_widget/widget_banner';
import {useOwnConnectionNotice} from 'src/components/use_own_connection_notice';
import type {ConnectionState} from 'src/state/connection_quality/reducer';
import {CallAlertType} from 'src/types/types';

type Props = {
    ownConnectionState: ConnectionState,
    videoMode: boolean,
};

export default function OwnConnectionBanner({ownConnectionState, videoMode}: Props) {
    const {formatMessage} = useIntl();
    const {notice, dismiss} = useOwnConnectionNotice(ownConnectionState, videoMode);

    if (!notice) {
        return null;
    }

    // Keyed by state, so a close that finishes fading after the state changed doesn't hide the new notice.
    return (
        <WidgetBanner
            id={'calls-widget-banner-connection'}
            key={`widget_banner_own_connection_${ownConnectionState}`}
            type={CallAlertType.Warning}
            icon='alert-outline'
            header={formatMessage(notice)}
            onCloseButtonClick={dismiss}
        />
    );
}
