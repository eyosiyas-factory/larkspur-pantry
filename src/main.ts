// HARNESS-PROVIDED app shape: the runtime serves the product. Write the product in src/product.ts.
import { serve } from "../runtime/index.ts";
import { product } from "./product.ts";

serve(product, { name: "product" });
