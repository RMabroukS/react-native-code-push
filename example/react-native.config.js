const path = require('path');
const pkg = require('../package.json');

// Link the library from the repository root (no npm install of the package needed).
module.exports = {
  dependencies: {
    [pkg.name]: {
      root: path.join(__dirname, '..'),
    },
  },
};
