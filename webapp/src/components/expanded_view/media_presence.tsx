// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import classNames from 'classnames';
import {useIsPresent} from 'motion/react';
import React from 'react';

// Both views draw the same see-through background, so the one leaving drops its own while they overlap.
export default function MediaPresence({children}: {children: React.ReactNode}) {
    const isPresent = useIsPresent();
    return (
        <div className={classNames('ExpandedView__mediaPresence', {'ExpandedView__mediaPresence--leaving': !isPresent})}>
            {children}
        </div>
    );
}
