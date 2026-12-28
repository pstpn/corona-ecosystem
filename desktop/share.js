'use strict';
const ru = navigator.language.startsWith('ru');
document.documentElement.lang = ru ? 'ru' : 'en';
document.querySelector('h1').textContent = ru ? 'Что показать?' : 'Choose what to share';
const cancel = document.querySelector('#cancel');
cancel.textContent = ru ? 'Отмена' : 'Cancel';
cancel.onclick = () => window.picker.select(null);
document.onkeydown = (e) => {
  if (e.key === 'Escape') cancel.click();
};
window.picker.sources().then((items) => {
  const root = document.querySelector('#sources');
  for (const item of items) {
    const button = document.createElement('button'),
      image = document.createElement('img'),
      label = document.createElement('span');
    image.alt = '';
    image.src = item.image;
    label.textContent = item.name;
    button.append(image, label);
    button.onclick = () => window.picker.select(item.id);
    root.append(button);
  }
});
