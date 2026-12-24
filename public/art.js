// Enfeites de Natal em ASCII. Só texto e cor, para não pesar.
const RAW = String.raw;

const scene = RAW`
  .      *        .       *       .
     .        *       .        .
  *       .  /_\   *      .       *
      .     /o  \      .     _===_
  .        /_  o_\   .       (o.o) .
     *     /o    \         \(  :  )/
   __||__ /__o__o_\  _\/_   (  :  )
  |__||__|   |_|    |_||_| (   :   )
~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~`;

const gift = RAW`
  *     .  _   _  .     *
     .    ( \_/ )    .
  .     ___\_|_/___     .
    *  |_____|_____|  *
       |     |     |
  .    |     |     |    .
~~~~~~~|_____|_____|~~~~~~~`;

const snowman = RAW`
  *    .   _===_   .    *
     o     (^o^)     o
  .     \ (  :  ) /     .
    *    ( . : . )    *
        (    :    )
~~~~~~~~~~~~~~~~~~~~~~~~~~~`;

const trees = RAW`
  .    *     .   *    .     *    .
     /\    .    /\       .  /\
 *  /o \  /\   /o \   /\   / o\  *
   /_o__\/o_\ /__o_\ /_o\ /o___\
~~~~~||~~~||~~~~||~~~~||~~~~||~~~~~`;

const color = { "~": "snow", ".": "snow", "*": "gold", o: "ball", "/": "leaf", "\\": "leaf", _: "leaf" };
const giftColor = { ...color, _: "ball", "|": "ball", "/": "gold", "\\": "gold", "(": "gold", ")": "gold" };
const manColor = { "~": "snow", "*": "gold", "=": "ball", _: "ball", o: "gold" };

function draw(text, map) {
  // Junta letras vizinhas da mesma cor num pedaço só.
  const body = text.slice(1).replace(/(\S)\1*/g, (run, c) => (map[c] ? `<i class="${map[c]}">${run}</i>` : run));
  return `<pre class="art" aria-hidden="true">${body}</pre>`;
}

export const art = {
  scene: draw(scene, color),
  gift: draw(gift, giftColor),
  snowman: draw(snowman, manColor),
  trees: draw(trees, color),
  lights: `<div class="lights" aria-hidden="true">${Array.from({ length: 24 }, (_, i) => `<span>~~<i class="b${i % 4}">o</i></span>`).join("")}</div>`,
};
