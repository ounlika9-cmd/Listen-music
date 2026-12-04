import { getApp } from '../server/index.js';

export default async function handler(req, res) {
  const app = await getApp();
  return app(req, res);
}
