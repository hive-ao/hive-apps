import baseConfig from '../upstream/jest.config.js';

/** @type {import('jest').Config} */
export default {
  ...baseConfig,
  // 패키지 이름을 받아 둔 upstream/packages 소스로 잇는다.
  moduleNameMapper: {
    '^@autocast/([^/]+)/(.*)$': '<rootDir>../upstream/packages/$1/src/$2',
    '^@autocast/([^/]+)$': '<rootDir>../upstream/packages/$1/src',
    '^(.+)\\.js$': ['$1.ts', '$1.js', '$1/index.ts', '$1/index.js', '$1'],
  },
  moduleDirectories: ['node_modules'],
  modulePaths: [],
  testTimeout: 30_000,
};
