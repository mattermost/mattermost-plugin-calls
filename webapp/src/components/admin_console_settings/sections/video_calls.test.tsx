// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {render, screen} from '@testing-library/react';
import React from 'react';
import {IntlProvider} from 'react-intl';
import {untranslatable} from 'src/utils';

import VideoCallsSection from './video_calls';

describe('VideoCallsSection', () => {
    test('renders the title, subtitle and settings', () => {
        render(
            <IntlProvider locale='en'>
                <VideoCallsSection
                    settingsList={[
                        <div
                            key='setting1'
                            data-testid='setting1'
                        >{untranslatable('Setting 1')}</div>,
                        <div
                            key='setting2'
                            data-testid='setting2'
                        >{untranslatable('Setting 2')}</div>,
                    ]}
                />
            </IntlProvider>,
        );

        expect(screen.getByTestId('calls-video-calls-section')).toBeInTheDocument();
        expect(screen.getByText('Video calls')).toBeInTheDocument();
        expect(screen.getByText('Let participants turn on their camera during a call')).toBeInTheDocument();
        expect(screen.getByTestId('setting1')).toBeInTheDocument();
        expect(screen.getByTestId('setting2')).toBeInTheDocument();
    });
});
