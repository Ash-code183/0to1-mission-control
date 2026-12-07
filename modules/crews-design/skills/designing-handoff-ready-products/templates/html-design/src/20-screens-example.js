// One file per area. frame() registers a state: one label, both devices (or na: {phone: 'reason'}).
frame({
  label: 'A1', area: 'A · Example', title: 'Empty: new user, $0', state: 'new user, no money',
  web: () => `<div style="padding:64px">${C.button('Add cash')}</div>`,
  phone: () => `<div style="padding:24px">${C.button('Add cash')}</div>`,
});
