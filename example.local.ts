// Copy this file to local.ts and replace the example names.
// local.ts sits next to glide.ts. It is gitignored, and it is only for
// variables. Keep features in glide.ts.
//
// glide.include("local.ts") runs this file as part of the config. The
// names are read later, when a mapping asks for them.

declare global {
    interface GlideGlobals {
        // $my-name
        my_name?: string;
        // $my-boss-name
        my_boss_name?: string;
    }
}

glide.g.my_name = "Example Name";
glide.g.my_boss_name = "Example Name";
