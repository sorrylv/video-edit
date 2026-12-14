const path = require('node:path')

module.exports = {
  packagerConfig: {
    asar: true,
    executableName: 'remix-workbench',
    appBundleId: 'local.remix-workbench',
    extraResource: [path.join(__dirname, 'resources', 'bin')],
    ignore: [/^\/out(?:\/|$)/, /^\/src(?:\/|$)/, /^\/scripts(?:\/|$)/, /^\/resources(?:\/|$)/, /\.docx$/],
  },
  makers: [
    { name: '@electron-forge/maker-dmg', config: { name: 'Remix-Workbench' } },
    { name: '@electron-forge/maker-squirrel', config: { name: 'remix_workbench' } },
  ],
}
