/** @type {import('@gencow/core').GencowConfig} */
export default {
    rootDir: "./gencow",
    schema: ["./gencow/schema-auth.ts", "./gencow/schema.ts"],
    codegen: {
        outDir: "./src/gencow",
        authSchema: { emitRelations: true },
    },
    storage: "./.gencow/uploads",
    db: { url: "./.gencow/data" },
    port: 5517,
};
