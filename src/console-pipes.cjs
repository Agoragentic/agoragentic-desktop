"use strict";

// A packaged GUI or a test launcher can outlive the terminal collecting its
// output. Node's warning handler writes to stderr even after that reader exits.
function handleConsolePipeError(error) {
  if (error.code !== "EPIPE") throw error;
}

function guardConsolePipes() {
  for (const stream of [process.stdout, process.stderr]) {
    if (stream && !stream.listeners("error").includes(handleConsolePipeError))
      stream.on("error", handleConsolePipeError);
  }
}

module.exports = { guardConsolePipes };
