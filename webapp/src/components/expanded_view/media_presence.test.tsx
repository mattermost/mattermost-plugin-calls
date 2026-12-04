// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {act, render, screen} from '@testing-library/react';
import {AnimatePresence, domAnimation, LazyMotion, m} from 'motion/react';
import React from 'react';

import MediaPresence from './media_presence';

describe('MediaPresence', () => {
    const element = (show: boolean) => (
        <LazyMotion features={domAnimation}>
            <AnimatePresence>
                {show &&
                    <m.div
                        key='view'
                        exit={{opacity: 0, transition: {duration: 10}}}
                    >
                        <MediaPresence>
                            <div data-testid='view'/>
                        </MediaPresence>
                    </m.div>
                }
            </AnimatePresence>
        </LazyMotion>
    );

    test('marks its view as leaving while it animates out, so the arriving view draws the background', () => {
        const {rerender} = render(element(true));
        const wrapper = screen.getByTestId('view').parentElement;
        expect(wrapper).toHaveClass('ExpandedView__mediaPresence');
        expect(wrapper).not.toHaveClass('ExpandedView__mediaPresence--leaving');

        act(() => {
            rerender(element(false));
        });

        expect(screen.getByTestId('view').parentElement).toHaveClass('ExpandedView__mediaPresence--leaving');
    });
});
