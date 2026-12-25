import { errorMessage } from '../shared';
import { runStopsPipelineCli } from './cli';

runStopsPipelineCli().catch((error: unknown) => {
  console.error(errorMessage(error));
  process.exitCode = 1;
});
