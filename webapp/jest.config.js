// Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

const config = {
    testPathIgnorePatterns: [
        '/node_modules/',
        '/non_npm_dependencies/',
        '/mattermost-webapp/',
    ],
    clearMocks: true,
    collectCoverage: true,
    collectCoverageFrom: [
        './src/**/*.{js,jsx,ts,tsx}',
    ],
    coverageReporters: [
        'text',
        'text-summary',
        'lcov',
    ],
    moduleNameMapper: {
        '^.+\\.(jpg|jpeg|png|gif|eot|otf|webp|svg|ttf|woff|woff2|mp4|webm|wav|mp3|m4a|aac|oga)$': 'identity-obj-proxy',
        '^.+\\.(css|less|scss)$': 'identity-obj-proxy',
        '^@mattermost/compass-ui/styles$': 'identity-obj-proxy',
        '^.*i18n.*\\.(json)$': '<rootDir>/tests/i18n_mock.json',
        '^bundle-loader\\?lazy\\!(.*)$': '$1',

        // The standalone bundle imports webapp code through this alias.
        '^plugin/(.*)$': '<rootDir>/src/$1',
        '^(react|react-dom|react-intl|react-redux)$': '<rootDir>/node_modules/$1',
    },
    moduleDirectories: [
        'node_modules',
    ],
    modulePaths: [
        '<rootDir>',
        '<rootDir>/non_npm_dependencies',
    ],
    reporters: [
        'default',
        'jest-junit',
    ],
    transformIgnorePatterns: [
        'node_modules/(?!react-native|react-router|mattermost-webapp|mattermost-redux|semver-parser|serialize-error|@mattermost/calls-common|@mattermost/compass-ui)',
    ],
    setupFiles: [
        'jest-canvas-mock',
    ],
    setupFilesAfterEnv: [
        '<rootDir>/src/setup_jest.ts',
    ],
    testEnvironment: 'jsdom',
    testEnvironmentOptions: {
        url: 'http://localhost:8065',
    },
};

module.exports = config;
