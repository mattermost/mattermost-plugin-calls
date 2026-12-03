// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React from 'react';
import {IntlProvider} from 'react-intl';

import SelfViewMenu from './self_view_menu';

// SelfView controls the menu's open state; on its own the menu keeps track of it itself.
describe('SelfViewMenu on its own', () => {
    const renderMenu = () => {
        const onHide = jest.fn();
        const onMove = jest.fn();
        render(
            <IntlProvider locale='en'>
                <SelfViewMenu
                    corner='bottom-right'
                    onMove={onMove}
                    onHide={onHide}
                />
            </IntlProvider>,
        );
        return {onHide, onMove, button: screen.getByRole('button', {name: 'Self view options'})};
    };

    test('opens and closes from its own button', async () => {
        const {button} = renderMenu();

        await userEvent.click(button);
        expect(screen.getByRole('menu', {name: 'Self view options'})).toBeInTheDocument();
        expect(button).toHaveAttribute('aria-expanded', 'true');

        await userEvent.click(button);
        expect(screen.queryByRole('menu')).not.toBeInTheDocument();
        expect(button).toHaveAttribute('aria-expanded', 'false');
    });

    test('hides the self view, closing the menu', async () => {
        const {button, onHide} = renderMenu();
        await userEvent.click(button);

        await userEvent.click(screen.getByRole('menuitem', {name: 'Hide self view'}));

        expect(onHide).toHaveBeenCalled();
        expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    });

    test('opens the corner submenu only from the Move item with the right arrow', async () => {
        const {button, onMove} = renderMenu();
        await userEvent.click(button);
        expect(screen.getByRole('menuitem', {name: 'Hide self view'})).toHaveFocus();

        await userEvent.keyboard('{ArrowRight}');
        expect(screen.queryByRole('menuitemradio')).not.toBeInTheDocument();

        await userEvent.keyboard('{ArrowDown}{ArrowRight}');
        expect(screen.getByRole('menuitemradio', {name: 'Bottom right'})).toHaveFocus();
        expect(screen.getByRole('menuitemradio', {name: 'Bottom right'})).toHaveAttribute('aria-checked', 'true');

        await userEvent.click(screen.getByRole('menuitemradio', {name: 'Top left'}));
        expect(onMove).toHaveBeenCalledWith('top-left');
        expect(screen.queryByRole('menu')).not.toBeInTheDocument();
        expect(button).toHaveFocus();
    });

    test('keeps the corner submenu open and focus in place on keys it does not handle', async () => {
        const {button, onMove} = renderMenu();
        await userEvent.click(button);
        await userEvent.click(screen.getByRole('menuitem', {name: 'Move self view'}));
        const bottomRight = screen.getByRole('menuitemradio', {name: 'Bottom right'});
        expect(bottomRight).toHaveFocus();

        await userEvent.keyboard('a');

        expect(bottomRight).toHaveFocus();
        expect(screen.getByRole('menu', {name: 'Self view options'})).toBeInTheDocument();
        expect(onMove).not.toHaveBeenCalled();
    });
});
