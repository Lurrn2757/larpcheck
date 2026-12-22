let online = 12847;

export function watchCommunity(render) {
  render(online);
  setInterval(() => {
    online += Math.floor(Math.random() * 9) - 3;
    render(online);
  }, 2000);
}
