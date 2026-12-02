const path = require('path');
const { getDefaultConfig, mergeConfig } = require('@react-native/metro-config');

const root = path.resolve(__dirname, '..');
const pkg = require('../package.json');

const escape = s => s.replace(/[/\\^$*+?.()|[\]{}]/g, '\\$&');
// The library's own devDependencies (react, react-native) must not be bundled a second time.
const blockedModules = ['react', 'react-native'].map(
  m => new RegExp(`^${escape(path.join(root, 'node_modules', m))}\\/.*$`),
);

/**
 * Metro configuration: resolves '@rmabrouks/react-native-code-push' to ../src (the library source)
 * and everything else from example/node_modules.
 *
 * @type {import('@react-native/metro-config').MetroConfig}
 */
const config = {
  watchFolders: [root],
  resolver: {
    blockList: blockedModules,
    extraNodeModules: {
      [pkg.name]: root,
      react: path.join(__dirname, 'node_modules/react'),
      'react-native': path.join(__dirname, 'node_modules/react-native'),
    },
    nodeModulesPaths: [path.join(__dirname, 'node_modules'), path.join(root, 'node_modules')],
  },
};

module.exports = mergeConfig(getDefaultConfig(__dirname), config);
