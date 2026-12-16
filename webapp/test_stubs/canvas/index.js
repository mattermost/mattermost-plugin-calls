// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

'use strict';

// Satisfies jest-environment-jsdom's optional canvas peer dependency without the native build.
// jsdom falls back to no canvas when this throws; tests use jest-canvas-mock instead.
throw new Error('canvas is stubbed in tests');
