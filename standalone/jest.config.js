// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

// Mirrors the module resolution in webpack.config.js, so tests can import webapp code the way the bundle does.
const config = {
    testPathIgnorePatterns: [
        '/node_modules/',
        '/dist/',
    ],
    clearMocks: true,
    moduleNameMapper: {
        '^.+\\.(css|less|scss)$': '<rootDir>/tests/style_mock.js',
        '^.+\\.(jpg|jpeg|png|gif|svg|mp3|wav)$': '<rootDir>/tests/style_mock.js',
        '^@mattermost/compass-ui/styles$': '<rootDir>/tests/style_mock.js',
        '^plugin/(.*)$': '<rootDir>/../webapp/src/$1',
        '^src/(.*)$': ['<rootDir>/src/$1', '<rootDir>/../webapp/src/$1'],

        // One copy of React and its bindings for both packages, as in webpack.config.js.
        '^(react|react-dom|react-dom/client|react-intl|react-redux|redux)$': '<rootDir>/node_modules/$1',
    },
    transformIgnorePatterns: [
        'node_modules/(?!mattermost-redux|semver-parser|serialize-error|@mattermost/calls-common|@mattermost/compass-ui)',
    ],
    setupFilesAfterEnv: [
        '<rootDir>/tests/setup_jest.ts',
    ],
    testEnvironment: 'jsdom',
    testEnvironmentOptions: {
        url: 'http://localhost:8065',
    },
};

module.exports = config;
