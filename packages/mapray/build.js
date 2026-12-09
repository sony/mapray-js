import { RollupProject } from "../../scripts/build-tool.mjs";

import Chokidar from "chokidar";



const args = process.argv.slice(2);
const mode = (
    args.includes( "min" )   ? "min":
    args.includes( "devel" ) ? "devel":
    /*                      */ "prod"
);
const action_watch = args.includes( "watch" );
const action_clean = args.includes( "clean" );
const only_es = args.includes( "--only-es" );



const project = new RollupProject("mapray");

if ( action_clean ) {
    project.clean();
}
else {
    const targets = only_es ? ["es"] : ["es", "umd"];
    if ( action_watch ) {
        project.watch({ Chokidar, mode, targets });
    }
    else {
        process.exitCode = project.build({ mode, targets });
    }
}
