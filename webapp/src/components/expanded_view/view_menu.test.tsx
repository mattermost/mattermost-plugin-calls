// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React from 'react';
import {IntlProvider} from 'react-intl';

import ViewMenu from './view_menu';

describe('ViewMenu', () => {
    const renderMenu = (view: 'speaker' | 'speaker-side' | 'grid' = 'speaker') => {
        const onChange = jest.fn();
        render(
            <IntlProvider locale='en'>
                <ViewMenu
                    view={view}
                    onChange={onChange}
                />
            </IntlProvider>,
        );
        return onChange;
    };

    test('names the button so the visible View label is part of the name', () => {
        renderMenu();

        const button = screen.getByRole('button', {name: 'View, change call layout'});
        expect(button).toHaveTextContent('View');
        expect(button).toHaveAttribute('aria-haspopup', 'true');
        expect(button).toHaveAttribute('aria-expanded', 'false');
    });

    test('switches layout from a radio group and returns focus to the button', async () => {
        const onChange = renderMenu();

        await userEvent.click(screen.getByRole('button', {name: 'View, change call layout'}));

        const group = screen.getByRole('radiogroup', {name: 'View, change call layout'});
        expect(group).toBeInTheDocument();
        expect(screen.getByRole('radio', {name: 'Speaker'})).toHaveAttribute('aria-checked', 'true');
        expect(screen.getByRole('radio', {name: 'Speaker with side strip'})).toHaveAttribute('aria-checked', 'false');
        expect(screen.getByRole('radio', {name: 'Grid'})).toHaveAttribute('aria-checked', 'false');

        await userEvent.click(screen.getByRole('radio', {name: 'Speaker with side strip'}));

        expect(onChange).toHaveBeenCalledWith('speaker-side');
        expect(screen.getByRole('button', {name: 'View, change call layout'})).toHaveFocus();
        expect(screen.queryByRole('radiogroup')).not.toBeInTheDocument();
    });
});
