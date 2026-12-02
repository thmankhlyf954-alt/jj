# Builds the on-device image model for Sama Business from the original Keras MobileNetV2 weights.
# The result is committed in web/public/models/mobilenet_v2_embed_f16_v1/ (with SHA256SUMS), so
# no build and no phone ever downloads it from Google (whose copy now answers 403).
#
# Reproduce (Python 3.13):
#   curl -L -o w.h5 https://github.com/JonathanCMitchell/mobilenet_v2_keras/releases/download/v1.1/mobilenet_v2_weights_tf_dim_ordering_tf_kernels_1.0_224_no_top.h5
#     (SHA-256 f8aff69536bd77a692c594f559c798c19bf7f3f36668fc9fa00b21c6aab4797c, the file Keras uses)
#   pip install tensorflow-cpu==2.20.0 tf-keras==2.20.1 jax "setuptools<81"
#   pip install --no-deps tensorflowjs==4.22.0 tensorflow-hub==0.16.1
#   python scripts/build_image_model.py w.h5 /tmp/mnv2
#   python -m tensorflowjs.converters.converter --input_format=tf_saved_model \
#     --output_format=tfjs_graph_model --quantize_float16="*" /tmp/mnv2_saved out_dir
#   (tensorflowjs imports tensorflow_decision_forests, unused here: an empty stub module is enough)
# Checked: on test images the TF.js output matches TensorFlow with cosine similarity >= 0.9996.
# Input: 224x224 RGB photo with pixels in [0, 1]. Output: the 1280-number feature vector
# (global average pooling of the last convolution), the same kind of vector as before.
import hashlib, os, sys
os.environ["TF_USE_LEGACY_KERAS"] = "1"
import tf_keras as keras
import tensorflow as tf

weights, out = sys.argv[1], sys.argv[2]
inp = keras.Input((224, 224, 3), name="photo")
x = keras.layers.Rescaling(2.0, offset=-1.0, name="to_minus1_1")(inp)  # [0,1] -> [-1,1] as MobileNetV2 expects
base = keras.applications.MobileNetV2(input_shape=(224, 224, 3), include_top=False, weights=weights, pooling="avg")
model = keras.Model(inp, base(x), name="sama_mobilenet_v2_embed")
print("params", model.count_params(), "output", model.output_shape)
tf.saved_model.save(model, out + "_saved")
