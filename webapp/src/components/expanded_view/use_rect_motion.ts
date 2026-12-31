// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {useMotionValue} from 'motion/react';
import {useEffect, useLayoutEffect, useRef} from 'react';

import {moveRectValues, RectMotionValues, StageRect} from './stage_motion';

// Motion values that follow a rect: they jump into place the first time and glide when the layout changes.
export function useRectMotion(rect: StageRect | null, layoutKey: string): RectMotionValues {
    const x = useMotionValue(0);
    const y = useMotionValue(0);
    const width = useMotionValue(0);
    const height = useMotionValue(0);
    const positionedRef = useRef(false);
    const prevKeyRef = useRef(layoutKey);

    useLayoutEffect(() => {
        if (!rect) {
            prevKeyRef.current = layoutKey;
            return;
        }
        const layoutChanged = positionedRef.current && prevKeyRef.current !== layoutKey;
        prevKeyRef.current = layoutKey;

        const animating = x.isAnimating() || y.isAnimating() || width.isAnimating() || height.isAnimating();
        const shouldAnimate = layoutChanged || (positionedRef.current && animating);
        moveRectValues({x, y, width, height}, rect, shouldAnimate);
        positionedRef.current = true;
    }, [rect?.x, rect?.y, rect?.width, rect?.height, layoutKey]);

    useEffect(() => () => {
        x.stop();
        y.stop();
        width.stop();
        height.stop();
    }, []);

    return {x, y, width, height};
}
