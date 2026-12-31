// Keep authentication, signed manifests and file streaming in the update Worker.
export default {
  async fetch(request, env) {
    return env.UPDATE_SERVICE.fetch(request);
  },
};
