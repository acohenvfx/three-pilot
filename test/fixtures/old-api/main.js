import * as THREE from 'three/webgpu';
import { pass, cache, label } from 'three/tsl';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';
const renderer = new THREE.WebGPURenderer();
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
const clock = new THREE.Clock();
const post = new THREE.PostProcessing( renderer );
post.outputNode = pass( scene, camera );
const m = new THREE.Matrix3(); m.scale( 2, 2 );
mesh.scale.set( 1, 1, 1 );
async function loop() { await renderer.renderAsync( scene, camera ); await post.renderAsync(); }
const env = await pmrem.fromEquirectangularAsync( tex );
