// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import ChevronDownIcon from '@mattermost/compass-icons/components/chevron-down';
import ChevronLeftIcon from '@mattermost/compass-icons/components/chevron-left';
import ChevronRightIcon from '@mattermost/compass-icons/components/chevron-right';
import ChevronUpIcon from '@mattermost/compass-icons/components/chevron-up';
import {Icon} from '@mattermost/compass-ui/components/icon';
import {IconButton} from '@mattermost/compass-ui/components/icon-button';
import React, {useEffect, useRef} from 'react';
import {useIntl} from 'react-intl';

import type {FilmstripPager} from './stage_motion';

type Props = {
    pager: FilmstripPager<string>;
    vertical: boolean;
    onPageChange: (page: number) => void;
};

export default function FilmstripPagerButtons({pager, vertical, onPageChange}: Props) {
    const {formatMessage} = useIntl();
    const buttonRefs = useRef<Record<string, HTMLButtonElement | null>>({});
    const focusAfterFlipRef = useRef<string | null>(null);

    // A button that just became disabled would drop focus, so it moves to the other one.
    useEffect(() => {
        const id = focusAfterFlipRef.current;
        focusAfterFlipRef.current = null;
        if (id) {
            buttonRefs.current[id]?.focus();
        }
    }, [pager.page]);

    const buttons = [
        {
            id: 'prev',
            rect: pager.prev,
            glyph: vertical ? <ChevronUpIcon/> : <ChevronLeftIcon/>,
            label: formatMessage({defaultMessage: 'Previous participants'}),
            target: pager.page - 1,
            disabled: pager.page === 0,
        },
        {
            id: 'next',
            rect: pager.next,
            glyph: vertical ? <ChevronDownIcon/> : <ChevronRightIcon/>,
            label: formatMessage({defaultMessage: 'Next participants'}),
            target: pager.page + 1,
            disabled: pager.page >= pager.pageCount - 1,
        },
    ];

    return (
        <>
            {buttons.map((button) => (
                <div
                    key={button.id}
                    className='DMVideoStage__pager'
                    style={{transform: `translate(${button.rect.x}px, ${button.rect.y}px)`}}
                >
                    <IconButton
                        ref={(el: HTMLButtonElement | null) => {
                            buttonRefs.current[button.id] = el;
                        }}
                        icon={<Icon glyph={button.glyph}/>}
                        size='small'
                        // eslint-disable-next-line react/style-prop-object
                        style='inverted'
                        aria-label={button.label}
                        disabled={button.disabled}
                        onClick={() => {
                            const atEnd = button.target <= 0 || button.target >= pager.pageCount - 1;
                            focusAfterFlipRef.current = atEnd ? buttons.find((other) => other.id !== button.id)?.id ?? null : null;
                            onPageChange(button.target);
                        }}
                    />
                </div>
            ))}
        </>
    );
}
