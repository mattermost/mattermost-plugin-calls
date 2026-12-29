// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {fireEvent, render, screen, within} from '@testing-library/react';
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

    test('focuses the selected layout when it opens and moves through the layouts with the keyboard, wrapping at the ends', async () => {
        renderMenu('speaker-side');
        await userEvent.click(screen.getByRole('button', {name: 'View, change call layout'}));
        const speaker = screen.getByRole('radio', {name: 'Speaker'});
        const side = screen.getByRole('radio', {name: 'Speaker with side strip'});
        const grid = screen.getByRole('radio', {name: 'Grid'});
        expect(side).toHaveFocus();

        await userEvent.keyboard('{ArrowDown}');
        expect(grid).toHaveFocus();
        await userEvent.keyboard('{ArrowRight}');
        expect(speaker).toHaveFocus();
        await userEvent.keyboard('{ArrowUp}');
        expect(grid).toHaveFocus();
        await userEvent.keyboard('{ArrowLeft}');
        expect(side).toHaveFocus();
        await userEvent.keyboard('{Home}');
        expect(speaker).toHaveFocus();
        await userEvent.keyboard('{End}');
        expect(grid).toHaveFocus();
    });

    test('Escape closes the menu and returns focus to the button', async () => {
        renderMenu();
        const button = screen.getByRole('button', {name: 'View, change call layout'});
        await userEvent.click(button);

        await userEvent.keyboard('{Escape}');

        expect(screen.queryByRole('radiogroup')).not.toBeInTheDocument();
        expect(button).toHaveFocus();
    });

    test('Tab closes the menu without pulling focus back to the button', async () => {
        renderMenu();
        const button = screen.getByRole('button', {name: 'View, change call layout'});
        await userEvent.click(button);

        fireEvent.keyDown(document.activeElement as Element, {key: 'Tab'});

        expect(screen.queryByRole('radiogroup')).not.toBeInTheDocument();
        expect(button).not.toHaveFocus();
    });

    test('leaves the menu open and focus in place on keys it does not handle', async () => {
        const onChange = renderMenu('grid');
        await userEvent.click(screen.getByRole('button', {name: 'View, change call layout'}));
        const grid = screen.getByRole('radio', {name: 'Grid'});

        await userEvent.keyboard('a');

        expect(screen.getByRole('radiogroup')).toBeInTheDocument();
        expect(grid).toHaveFocus();
        expect(onChange).not.toHaveBeenCalled();
    });

    test('closes on a click outside, but not on one inside, and toggles from its button', async () => {
        renderMenu();
        const button = screen.getByRole('button', {name: 'View, change call layout'});
        await userEvent.click(button);

        fireEvent.mouseDown(screen.getByRole('radio', {name: 'Grid'}));
        expect(screen.getByRole('radiogroup')).toBeInTheDocument();

        fireEvent.mouseDown(document.body);
        expect(screen.queryByRole('radiogroup')).not.toBeInTheDocument();

        await userEvent.click(button);
        expect(screen.getByRole('radiogroup')).toBeInTheDocument();
        await userEvent.click(button);
        expect(screen.queryByRole('radiogroup')).not.toBeInTheDocument();
    });

    test('closes an open menu when it becomes disabled', async () => {
        const {rerender} = render(
            <IntlProvider locale='en'>
                <ViewMenu
                    view='speaker'
                    onChange={jest.fn()}
                />
            </IntlProvider>,
        );
        await userEvent.click(screen.getByRole('button', {name: 'View, change call layout'}));
        expect(screen.getByRole('radiogroup')).toBeInTheDocument();

        rerender(
            <IntlProvider locale='en'>
                <ViewMenu
                    view='speaker'
                    onChange={jest.fn()}
                    disabled={true}
                />
            </IntlProvider>,
        );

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
