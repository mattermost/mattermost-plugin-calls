// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React, {useState} from 'react';
import {IntlProvider} from 'react-intl';

import FilmstripPagerButtons from './filmstrip_pager';
import type {FilmstripPager} from './stage_motion';

const pagerAt = (page: number, pageCount: number): FilmstripPager => ({
    prev: {x: 10, y: 20, width: 32, height: 32},
    next: {x: 300, y: 20, width: 32, height: 32},
    page,
    pageCount,
    onPage: ['self'],
});

function Harness({pageCount, vertical = false, onPageChange = jest.fn()}: {pageCount: number; vertical?: boolean; onPageChange?: (page: number) => void}) {
    const [page, setPage] = useState(0);
    return (
        <IntlProvider locale='en'>
            <FilmstripPagerButtons
                pager={pagerAt(page, pageCount)}
                vertical={vertical}
                onPageChange={(next) => {
                    onPageChange(next);
                    setPage(next);
                }}
            />
        </IntlProvider>
    );
}

describe('FilmstripPagerButtons', () => {
    test('places the buttons where the filmstrip asks for them', () => {
        render(<Harness pageCount={2}/>);

        expect(screen.getByRole('button', {name: 'Previous participants'}).parentElement).toHaveStyle({transform: 'translate(10px, 20px)'});
        expect(screen.getByRole('button', {name: 'Next participants'}).parentElement).toHaveStyle({transform: 'translate(300px, 20px)'});
    });

    test('pages through the middle without moving focus, and hands focus over at the last page', async () => {
        const onPageChange = jest.fn();
        render(
            <Harness
                pageCount={3}
                onPageChange={onPageChange}
            />,
        );
        const previous = screen.getByRole('button', {name: 'Previous participants'});
        const next = screen.getByRole('button', {name: 'Next participants'});
        expect(previous).toBeDisabled();

        await userEvent.click(next);
        expect(onPageChange).toHaveBeenLastCalledWith(1);
        expect(previous).toBeEnabled();
        expect(next).toHaveFocus();

        await userEvent.click(next);
        expect(onPageChange).toHaveBeenLastCalledWith(2);
        expect(next).toBeDisabled();
        expect(previous).toHaveFocus();
    });

    test('uses up and down chevrons for a side column', () => {
        const {container: column} = render(
            <Harness
                pageCount={2}
                vertical={true}
            />,
        );
        const {container: row} = render(<Harness pageCount={2}/>);

        const previousIcon = (container: HTMLElement) => container.querySelector('[aria-label="Previous participants"] svg')?.innerHTML;
        expect(previousIcon(column)).toBeTruthy();
        expect(previousIcon(column)).not.toBe(previousIcon(row));
    });
});
