const express = require('express');

// Express 4 ignores a rejected promise, which would leave the browser waiting forever.
// This passes any failure on to the error handler instead.
function catchAsync(handler) {
  return (req, res, next) => {
    try {
      Promise.resolve(handler(req, res, next)).catch(next);
    } catch (err) {
      next(err);
    }
  };
}

function asyncRouter() {
  const router = express.Router();
  for (const method of ['get', 'post', 'put', 'delete']) {
    const original = router[method].bind(router);
    router[method] = (path, ...handlers) => original(path, ...handlers.map(catchAsync));
  }
  return router;
}

module.exports = { asyncRouter, catchAsync };
