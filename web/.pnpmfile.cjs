// openapi-typescript 7.13 (the latest) prints the .d.ts with the TypeScript compiler API, which
// TypeScript 7 (native) no longer ships: its "typescript" export is only the version string.
// openapi-typescript therefore gets its own TypeScript 5.9 instead of the app's TypeScript 7,
// which still type-checks everything else. Remove this when openapi-typescript supports TS 7.
module.exports = {
  hooks: {
    readPackage(pkg) {
      if (pkg.name === "openapi-typescript" && pkg.peerDependencies?.typescript) {
        delete pkg.peerDependencies.typescript;
        pkg.dependencies = { ...pkg.dependencies, typescript: "5.9.3" };
      }
      return pkg;
    },
  },
};
