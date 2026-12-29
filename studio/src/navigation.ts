export const router = {
  push(url: string, _options?: { scroll: boolean }) {
    history.pushState(null, "", url);
    window.dispatchEvent(new PopStateEvent("popstate"));
  },
};
