// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {render, screen} from '@testing-library/react';
import React from 'react';
import {IntlProvider} from 'react-intl';

import {GenericErrorModal} from './generic_error_modal';

describe('GenericErrorModal', () => {
    test('fills the message with its values', () => {
        render(
            <IntlProvider locale='en'>
                <GenericErrorModal
                    show={true}
                    title={{id: 'test.title', defaultMessage: 'Unable to join call'}}
                    message={{id: 'test.message', defaultMessage: 'This call holds {count} participants.'}}
                    messageValues={{count: 8}}
                />
            </IntlProvider>,
        );

        expect(screen.getByText('This call holds 8 participants.')).toBeInTheDocument();
    });
});
