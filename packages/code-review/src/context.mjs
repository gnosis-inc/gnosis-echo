import { AsyncLocalStorage } from 'node:async_hooks';

// A review's repository and policy travel together, including across async forge calls.
const current = new AsyncLocalStorage();
export const reviewContext = () => current.getStore();
export const withReviewContext = (context, work) => current.run(context, work);
