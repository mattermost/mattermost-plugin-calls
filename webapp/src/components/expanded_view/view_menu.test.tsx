// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {render, screen, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React from 'react';
import {IntlProvider} from 'react-intl';

import ViewMenu from './view_menu';

describe('ViewMenu', () => {
    const renderMenu = (view: 'speaker' | 'speaker-side' | 'grid' = 'speaker', disabled = false) => {
        const onChange = jest.fn();
        render(
            <IntlProvider locale='en'>
                <ViewMenu
                    view={view}
                    onChange={onChange}
                    disabled={disabled}
                />
            </IntlProvider>,
        );
        return onChange;
    };

    test('names the button so the visible View label is part of the name and reflects the selected glyph', () => {
        renderMenu('speaker-side');

        const button = screen.getByRole('button', {name: 'View, change call layout'});
        expect(button).toHaveTextContent('View');
        expect(button).toHaveAttribute('aria-haspopup', 'true');
        expect(button).toHaveAttribute('aria-expanded', 'false');
        expect(within(button).getByTestId('view-glyph-speaker-side')).toBeInTheDocument();
    });

    test('switches layout from a radio group, marks the active option with a checkmark, and returns focus to the button', async () => {
        const onChange = renderMenu();

        await userEvent.click(screen.getByRole('button', {name: 'View, change call layout'}));

        const group = screen.getByRole('radiogroup', {name: 'View, change call layout'});
        expect(group).toBeInTheDocument();
        const speakerOption = screen.getByRole('radio', {name: 'Speaker'});
        const sideOption = screen.getByRole('radio', {name: 'Speaker with side strip'});
        const gridOption = screen.getByRole('radio', {name: 'Grid'});
        expect(speakerOption).toHaveAttribute('aria-checked', 'true');
        expect(sideOption).toHaveAttribute('aria-checked', 'false');
        expect(gridOption).toHaveAttribute('aria-checked', 'false');
        expect(speakerOption.querySelectorAll('svg')).toHaveLength(2);
        expect(sideOption.querySelectorAll('svg')).toHaveLength(1);

        await userEvent.click(sideOption);

        expect(onChange).toHaveBeenCalledWith('speaker-side');
        expect(screen.getByRole('button', {name: 'View, change call layout'})).toHaveFocus();
        expect(screen.queryByRole('radiogroup')).not.toBeInTheDocument();
    });

    test('cannot be opened while disabled', async () => {
        renderMenu('speaker', true);

        const button = screen.getByRole('button', {name: 'View, change call layout'});
        expect(button).toBeDisabled();

        await userEvent.click(button);

        expect(screen.queryByRole('radiogroup')).not.toBeInTheDocument();
    });
});
