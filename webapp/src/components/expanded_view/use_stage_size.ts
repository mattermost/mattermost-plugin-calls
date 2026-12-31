// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {RefObject, useLayoutEffect, useState} from 'react';

import type {Size} from './self_view/self_view_position';

// The stage's inner size, kept current as the window resizes. Null until it has a size.
export function useStageSize(ref: RefObject<HTMLElement>): Size | null {
    const [size, setSize] = useState<Size | null>(null);

    useLayoutEffect(() => {
        const el = ref.current;
        if (!el) {
            return undefined;
        }
        const measure = () => {
            const width = el.clientWidth;
            const height = el.clientHeight;
            if (width <= 0 || height <= 0) {
                return;
            }
            setSize((prev) => (prev && prev.width === width && prev.height === height ? prev : {width, height}));
        };
        measure();
        if (typeof ResizeObserver === 'undefined') {
            return undefined;
        }
        const observer = new ResizeObserver(measure);
        observer.observe(el);
        return () => observer.disconnect();
    }, []);

    return size;
}
