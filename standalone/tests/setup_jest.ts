// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

import {TextDecoder, TextEncoder} from 'util';

// jsdom lacks these, and livekit-client needs them as soon as it is imported.
// @ts-ignore
global.TextEncoder = TextEncoder;

// @ts-ignore
global.TextDecoder = TextDecoder;
