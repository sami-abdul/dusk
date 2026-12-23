/*
 * A vitest reporter that writes what every test file did, as plain data, to the file named in
 * CHECKS_REPORT. vitest's own JSON report leaves out errors thrown outside a test and errors in setup
 * and cleanup, and both make a run fail.
 */
import fs from 'node:fs';

export default class Reporter {
  onTestRunEnd(modules, strayErrors) {
    const files = modules.map((module) => {
      const tests = [...module.children.allTests()];
      const suites = [...module.children.allSuites()];
      return {
        file: module.moduleId,
        passed: module.state() === 'passed' || module.state() === 'skipped',
        seconds: seconds(tests.reduce((sum, test) => sum + (test.diagnostic()?.duration ?? 0), 0)),
        tests: tests.map((test) => ({ name: test.fullName, state: test.result().state, seconds: seconds(test.diagnostic()?.duration), ...firstError(test.result().errors) })),
        setup: [module, ...suites].filter((suite) => suite.errors().length > 0).map((suite) => ({ name: suite.fullName ?? '', ...firstError(suite.errors()) })),
      };
    });
    const stray = strayErrors.map((error) => ({ file: error.VITEST_TEST_PATH, ...firstError([error]) }));
    fs.writeFileSync(process.env.CHECKS_REPORT, JSON.stringify({ files, stray }));
  }
}

function seconds(ms = 0) {
  return Math.round(ms / 100) / 10;
}

function firstError(errors) {
  return errors?.length > 0 ? { message: errors[0].message ?? '', stack: errors[0].stack ?? '' } : {};
}
