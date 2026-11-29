// Application script of the screen
let connection;
function start() {
  connection = new COGS.CogsConnection(window.manifest || {});
  connection.addEventListener('event', (e) => console.log(e.name));
}
start();
